// /api/lyrics — a track's synced lyrics (cloudflare/lyrics.js): the words a
// person wrote for it (its `lyrics`), each line with the second it is sung.
//
// GET  /api/lyrics?id=123   what there is, for anyone:
//      200 { status: 'done', lines: [{ time, text }], source, text }
//          source: 'aligned_from_text' (the words written, timed by Gemini),
//          'manual' (timed by the admin by hand in the studio,
//          functions/api/lyrics-timing.js) or 'transcribed' (written by
//          Gemini from the audio, before that stopped; kept for those
//          tracks), null if not known
//      202 { status: 'processing', text }        being timed: ask again in a few seconds
//      200 { status: 'none' | 'failed', text }   not timed (yet); text: the written words,
//          '' when nobody wrote any (then there is nothing to show)
//
// POST /api/lyrics { "id": 123 }   times them now, for a signed-in account
//      (not a guest): Gemini hears the track and says when each written line
//      is sung, and the result is kept, so the next listener gets it at once.
//      The answer comes when they are timed (a minute or so); meanwhile the
//      same track's GET says 'processing'. If the listener leaves it goes on
//      for LEFT_MS; not done by then, the track is given back.
//      Words are never written from the audio: a track with none written is
//      refused (422 { error: 'no text' }).
//      401 not signed in · 403 guest · 404 no such track · 413 longer than 30
//      minutes (60 when the admin asks) · 429 { limit: 'account' | 'site' } today's requests used up ·
//      503 { status: 'none' } Gemini busy, try again later.
//
// POST /api/lyrics { "id": 123, "forceResync": true }   the admin only (403 for
//      anyone else, whatever the page says): times the words written now
//      again, even when they were timed or failed (by hand too: the studio's
//      lines are replaced by Gemini's). One request per track still:
//      while one is on its way the answer is 202. If it fails, lines timed
//      before stay as they were.
//
// Timed lines are shown only while the words written still have them: when
// the words are changed, the track is timed again on the next request.
//
// Pages secrets: GEMINI_API_KEY (Google AI Studio), SUPABASE_SERVICE_ROLE_KEY;
// GEMINI_MODEL optional (gemini-3.5-flash by default), GEMINI_THINKING optional
// (MINIMAL, LOW, MEDIUM or HIGH; unset, the model chooses).
// (tests: scripts/site/synced_lyrics.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { SUPABASE_URL, SUPABASE_KEY, isValidId } from '../../cloudflare/seo.js';
import {
  DEFAULT_MODEL, DEFAULT_THINKING, STALE_LOCK_MS, LyricsError, alignLyrics, audioMime, audioSource, cleanLines,
  durationSeconds, linesMatch, lyricUnits, failedOn, failureMark, noteLyricsRequest, overLyricsLimit, timedLinesOk, tooLong,
} from '../../cloudflare/lyrics.js';

const noStore = (res) => {
  res.headers.set('cache-control', 'no-store');
  return res;
};
const isStale = (row, now) => !row.lyrics_updated_at || Date.parse(row.lyrics_updated_at) < now - STALE_LOCK_MS;

/** What there is for a track, as its row stands now (units: its written lines) */
function lyricsOf(row, now) {
  const text = typeof row.lyrics === 'string' ? row.lyrics.trim() : '';
  const units = lyricUnits(text);
  // Nothing written: nothing to show, whatever was timed before
  if (!units.length) return { status: 'none', text: '', units };
  if (row.lyrics_status === 'done' && linesMatch(row.synced_lyrics, units)) {
    return { status: 'done', lines: row.synced_lyrics, source: row.lyrics_sync_source ?? null, text, units };
  }
  if (row.lyrics_status === 'processing' && !isStale(row, now)) return { status: 'processing', text, units };
  // A failure stands for the words it failed on; new words may be tried
  if (row.lyrics_status === 'failed' && failedOn(row.synced_lyrics, units)) return { status: 'failed', text, units };
  return { status: 'none', text, units };
}

/** What a reader is told */
function answer(found) {
  if (found.status === 'done') return json({ status: 'done', lines: found.lines, source: found.source, text: found.text });
  if (found.status === 'processing') return json({ status: 'processing', text: found.text }, 202);
  return json({ status: found.status, text: found.text });
}

// lyrics_sync_source: supabase/migrations/add_pending_lyrics_and_sync_mode.sql
const COLUMNS = 'lyrics,lyrics_status,synced_lyrics,lyrics_updated_at,lyrics_sync_source';

export async function onRequestGet({ request }) {
  const id = new URL(request.url).searchParams.get('id');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  // As any visitor reads it (a track not yet public is not shown), never from a cache
  const res = await fetch(`${SUPABASE_URL}/rest/v1/audio_library?id=eq.${id}&select=${COLUMNS}`, {
    headers: { apikey: SUPABASE_KEY },
  }).catch(() => null);
  if (!res?.ok) {
    console.error('lyrics: read failed', res?.status);
    return noStore(json({ error: 'not available' }, 503));
  }
  const [row] = await res.json();
  if (!row) return noStore(json({ error: 'track not found' }, 404));
  return noStore(answer(lyricsOf(row, Date.now())));
}

/**
 * How long a timing goes on once the listener who asked has left (closed the
 * page, lost the connection). Cloudflare ends it 30 seconds after they left,
 * whatever waitUntil holds: the track is given back while that can be done.
 * https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil
 */
export const LEFT_MS = 20 * 1000;

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.GEMINI_API_KEY || !env.R2) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  // Guests listen; timing lyrics costs, so it waits for a real account
  if (caller.isAnonymous) return json({ error: 'guest accounts cannot request lyrics' }, 403);

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? body.trackId ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  // Timing again what was timed: the admin's, as the server knows the caller
  const force = body.forceResync === true;
  if (force && !caller.isAdmin) return json({ error: 'admin only' }, 403);
  // Held by the server too: the listener may leave before it is done
  const work = timeTrack(env, id, caller, force, request.signal);
  context.waitUntil?.(work.catch(() => {}));
  return work;
}

/**
 * Times track [id]'s written words now, for [caller] ({ uid, isAdmin }, as
 * the server knows them); [force]: timed again even when they were (the
 * admin's); [gone]: the signal that they left, for a caller who may
 * (enable_request_signal in wrangler.toml). Answers as POST above. The tracks
 * the admin sends to Gemini from the studio are timed through here too
 * (functions/api/lyrics-queue-run.js).
 */
export async function timeTrack(env, id, caller, force = false, gone = null) {
  const found = await db(env, `audio_library?id=eq.${id}&select=status,user_id,file_url,duration,${COLUMNS}`);
  if (!found.ok) {
    console.error('lyrics: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [row] = await found.json();
  // A track not yet public: only its uploader and the admin know it is there
  if (!row || (row.status !== 'public' && !caller.isAdmin && row.user_id !== caller.uid)) return json({ error: 'track not found' }, 404);

  const now = Date.now();
  const current = lyricsOf(row, now);
  const { units, text } = current;
  // The words come from a person, never from the audio
  if (!units.length) return noStore(json({ error: 'no text', status: 'none', text: '' }, 422));
  // Already timed, being timed, or tried on these words and failed: said as
  // it is (only the admin may try a failed one again, or time a timed one again)
  const free = current.status === 'none'
    || (current.status === 'failed' && caller.isAdmin)
    || (current.status === 'done' && force);
  if (!free) return noStore(answer(current));

  const source = audioSource(row.file_url);
  if (!source) return json({ error: 'unsupported file' }, 422);
  const seconds = durationSeconds(row.duration);
  if (seconds && tooLong(seconds, 0, caller.isAdmin)) return json({ error: 'track too long' }, 413);

  // So many a day, per account and for the whole site; the site's owner has no limit
  if (!caller.isAdmin) {
    const over = await overLyricsLimit(env.R2, caller.uid, now);
    if (over) return json({ error: 'daily limit reached', limit: over }, 429);
  }

  // The lock: taken only if the row is still as it was read (one request per track)
  const unchanged = [
    `lyrics_status=eq.${encodeURIComponent(row.lyrics_status)}`,
    row.lyrics_updated_at ? `lyrics_updated_at=eq.${encodeURIComponent(row.lyrics_updated_at)}` : 'lyrics_updated_at=is.null',
  ].join('&');
  const locked = await db(env, `audio_library?id=eq.${id}&${unchanged}&select=id`, {
    method: 'PATCH',
    body: JSON.stringify({ lyrics_status: 'processing', lyrics_updated_at: new Date(now).toISOString() }),
  });
  if (!locked.ok) {
    console.error('lyrics: lock failed', locked.status);
    return json({ error: 'database update failed' }, 502);
  }
  if (!(await locked.json()).length) return json({ status: 'processing', text }, 202);

  // From here the lock is always given back: done, failed, or free to try again.
  // Whether the database took it (its own words stay out of the log: only its number)
  const release = async (fields) => {
    const res = await db(env, `audio_library?id=eq.${id}&lyrics_status=eq.processing`, {
      method: 'PATCH',
      body: JSON.stringify({ ...fields, lyrics_updated_at: new Date().toISOString() }),
    }).catch(() => null);
    if (!res?.ok) console.error('lyrics: track', id, 'not saved as', fields.lyrics_status, res?.status ?? 'no answer');
    return Boolean(res?.ok);
  };
  // How the track stands when this timing comes to nothing: the lines timed before stay
  const asBefore = { lyrics_status: current.status === 'done' ? 'done' : 'none' };
  // What the database won't take must not keep the track locked: once more, with its state alone
  const giveBack = async (fields) => (await release(fields)) || release(asBefore);

  // Not done LEFT_MS after the caller left: let go, as any failure that may pass
  let clock;
  let onLeft;
  const late = new Promise((_, reject) => {
    onLeft = () => { clock = setTimeout(() => reject(new LyricsError('the listener left', { retry: true })), LEFT_MS); };
  });
  late.catch(() => {});
  const inTime = (work) => Promise.race([work, late]);
  if (gone?.aborted) onLeft();
  else gone?.addEventListener('abort', onLeft, { once: true });

  try {
    // Counted against the day's requests; the admin's (the studio's queue too) leave the listeners' share whole
    if (!caller.isAdmin) await noteLyricsRequest(env.R2, caller.uid, id, now);
    const audio = await inTime(openAudio(env, source));
    if (!seconds && tooLong(null, audio.size, caller.isAdmin)) {
      audio.cancel();
      await giveBack(asBefore);
      return json({ error: 'track too long' }, 413);
    }
    // Streamed from the bucket to Google, never held whole
    const { readable, writable } = new FixedLengthStream(audio.size);
    audio.stream.pipeTo(writable).catch(() => {});
    const raw = await inTime(alignLyrics({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || DEFAULT_MODEL,
      thinkingLevel: env.GEMINI_THINKING || DEFAULT_THINKING,
      units,
      body: readable,
      size: audio.size,
      mimeType: audio.mimeType,
      name: `track-${id}`,
    }));
    const lines = cleanLines(raw, units, seconds);
    if (!lines.length) throw new LyricsError('no line heard');
    // Checked once more as it is kept: every line written, times in order, within the track
    if (!timedLinesOk(lines, units, seconds)) throw new LyricsError('lines out of order');

    const timedFrom = 'aligned_from_text';
    if (!(await release({ synced_lyrics: lines, lyrics_status: 'done', lyrics_sync_source: timedFrom }))) {
      throw new LyricsError('lines not saved', { retry: true });
    }
    return json({ status: 'done', lines, source: timedFrom, text });
  } catch (err) {
    const retry = !(err instanceof LyricsError) || err.retry;
    // Gemini's and the database's own words stay in the server's log
    console.error('lyrics: track', id, retry ? 'will be tried again:' : 'failed:', err?.message || err);
    // Timed again by the admin and failed: the lines timed before stay
    if (current.status === 'done') {
      await giveBack(asBefore);
      return json({ status: 'done', lines: current.lines, source: current.source, text, error: retry ? 'busy' : 'failed' }, retry ? 503 : 200);
    }
    await giveBack(retry ? asBefore : { lyrics_status: 'failed', synced_lyrics: failureMark(units) });
    return retry ? json({ status: 'none', error: 'busy' }, 503) : json({ status: 'failed', text });
  } finally {
    clearTimeout(clock);
    gone?.removeEventListener('abort', onLeft);
  }
}

/** The track's file as a stream of known length; LyricsError (not to retry) when it is missing (heard for search too: functions/api/admin/transcribe-pilot.js) */
export async function openAudio(env, source) {
  if (source.kind === 'r2') {
    const object = await env.R2.get(source.key);
    if (!object) throw new LyricsError('file missing');
    return {
      stream: object.body,
      size: object.size,
      mimeType: audioMime(source.key, object.httpMetadata?.contentType),
      cancel: () => object.body.cancel().catch(() => {}),
    };
  }
  const res = await fetch(source.url).catch(() => null);
  if (!res) throw new LyricsError('file unreachable', { retry: true });
  if (!res.ok) throw new LyricsError(`file ${res.status}`, { retry: res.status >= 500 });
  const size = Number(res.headers.get('content-length'));
  if (!size) throw new LyricsError('file has no length');
  return {
    stream: res.body,
    size,
    mimeType: audioMime(source.url, res.headers.get('content-type')),
    cancel: () => res.body.cancel().catch(() => {}),
  };
}
