// /api/lyrics — a track's synced lyrics (cloudflare/lyrics.js).
//
// GET  /api/lyrics?id=123   what there is, for anyone:
//      200 { status: 'done', lines: [{ time, text }] }
//      202 { status: 'processing' }               being written: ask again in a few seconds
//      200 { status: 'none' | 'failed', text }    none yet (text: the plain words, when the track has them)
//
// POST /api/lyrics { "id": 123 }   writes them now, for a signed-in account
//      (not a guest): Gemini hears the track and its lines are kept, so the
//      next listener gets them at once. The answer comes when they are written
//      (a minute or so); meanwhile the same track's GET says 'processing'.
//      401 not signed in · 403 guest · 404 no such track · 413 longer than 30
//      minutes · 429 { limit: 'account' | 'site' } today's requests used up ·
//      503 { status: 'none' } Gemini busy, try again later.
//
// Pages secrets: GEMINI_API_KEY (Google AI Studio), SUPABASE_SERVICE_ROLE_KEY;
// GEMINI_MODEL optional (gemini-3.5-flash by default), GEMINI_THINKING optional
// (MINIMAL, LOW, MEDIUM or HIGH; unset, the model chooses).
// (tests: scripts/site/synced_lyrics.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { SUPABASE_URL, SUPABASE_KEY, isValidId } from '../../cloudflare/seo.js';
import {
  DEFAULT_MODEL, DEFAULT_THINKING, STALE_LOCK_MS, LyricsError, audioMime, audioSource, cleanLines, durationSeconds,
  linesToText, noteLyricsRequest, overLyricsLimit, tooLong, transcribe,
} from '../../cloudflare/lyrics.js';

const noStore = (res) => {
  res.headers.set('cache-control', 'no-store');
  return res;
};
const isStale = (row, now) => !row.lyrics_updated_at || Date.parse(row.lyrics_updated_at) < now - STALE_LOCK_MS;

/** What a reader is told about a track's lyrics */
function state(row, now) {
  if (row.lyrics_status === 'done' && Array.isArray(row.synced_lyrics) && row.synced_lyrics.length) {
    return json({ status: 'done', lines: row.synced_lyrics });
  }
  if (row.lyrics_status === 'processing' && !isStale(row, now)) return json({ status: 'processing' }, 202);
  const text = typeof row.lyrics === 'string' ? row.lyrics.trim() : '';
  return json({ status: row.lyrics_status === 'failed' ? 'failed' : 'none', text });
}

const COLUMNS = 'lyrics,lyrics_status,synced_lyrics,lyrics_updated_at';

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
  return noStore(state(row, Date.now()));
}

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.GEMINI_API_KEY || !env.R2) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  // Guests listen; writing lyrics costs, so it waits for a real account
  if (caller.isAnonymous) return json({ error: 'guest accounts cannot request lyrics' }, 403);

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? body.trackId ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);

  const found = await db(env, `audio_library?id=eq.${id}&select=status,user_id,file_url,duration,${COLUMNS}`);
  if (!found.ok) {
    console.error('lyrics: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [row] = await found.json();
  // A track not yet public: only its uploader and the admin know it is there
  if (!row || (row.status !== 'public' && !caller.isAdmin && row.user_id !== caller.uid)) return json({ error: 'track not found' }, 404);

  const now = Date.now();
  // Already written, being written, or tried and failed: said as it is (only
  // the admin may try a failed one again)
  const free = row.lyrics_status === 'none' || (row.lyrics_status === 'failed' && caller.isAdmin) || (row.lyrics_status === 'processing' && isStale(row, now));
  if (!free) return noStore(state(row, now));

  const source = audioSource(row.file_url);
  if (!source) return json({ error: 'unsupported file' }, 422);
  const seconds = durationSeconds(row.duration);
  if (seconds && tooLong(seconds, 0)) return json({ error: 'track too long' }, 413);

  // So many a day, per account and for the whole site; the site's owner has no limit
  if (!caller.isAdmin) {
    const over = await overLyricsLimit(env.R2, caller.uid, now);
    if (over) return json({ error: 'daily limit reached', limit: over }, 429);
  }

  // The lock: taken only if nobody took it meanwhile (one request per track)
  const stale = new Date(now - STALE_LOCK_MS).toISOString();
  const takeable = [
    'lyrics_status.eq.none',
    ...(caller.isAdmin ? ['lyrics_status.eq.failed'] : []),
    `and(lyrics_status.eq.processing,or(lyrics_updated_at.is.null,lyrics_updated_at.lt."${stale}"))`,
  ];
  const locked = await db(env, `audio_library?id=eq.${id}&or=(${takeable.join(',')})&select=id`, {
    method: 'PATCH',
    body: JSON.stringify({ lyrics_status: 'processing', lyrics_updated_at: new Date(now).toISOString() }),
  });
  if (!locked.ok) {
    console.error('lyrics: lock failed', locked.status);
    return json({ error: 'database update failed' }, 502);
  }
  if (!(await locked.json()).length) return json({ status: 'processing' }, 202);
  await noteLyricsRequest(env.R2, caller.uid, id, now);

  // From here the lock is always given back: done, failed, or free to try again
  const release = (fields) =>
    db(env, `audio_library?id=eq.${id}&lyrics_status=eq.processing`, {
      method: 'PATCH',
      body: JSON.stringify({ ...fields, lyrics_updated_at: new Date().toISOString() }),
    });
  try {
    const audio = await openAudio(env, source);
    if (!seconds && tooLong(null, audio.size)) {
      audio.cancel();
      await release({ lyrics_status: 'none' });
      return json({ error: 'track too long' }, 413);
    }
    // Streamed from the bucket to Google, never held whole
    const { readable, writable } = new FixedLengthStream(audio.size);
    audio.stream.pipeTo(writable).catch(() => {});
    const raw = await transcribe({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || DEFAULT_MODEL,
      thinkingLevel: env.GEMINI_THINKING || DEFAULT_THINKING,
      body: readable,
      size: audio.size,
      mimeType: audio.mimeType,
      name: `track-${id}`,
    });
    const lines = cleanLines(raw, seconds);
    if (!lines.length) throw new LyricsError('no words');

    const saved = await release({ synced_lyrics: lines, lyrics_status: 'done' });
    if (!saved.ok) throw new LyricsError(`save: ${saved.status}`, { retry: true });
    // The plain words too, for the apps and the track page, when it has none
    // (and only if nobody wrote some meanwhile)
    if (!(typeof row.lyrics === 'string' && row.lyrics.trim())) {
      const unchanged = row.lyrics == null ? 'is.null' : `eq.${encodeURIComponent(row.lyrics)}`;
      await db(env, `audio_library?id=eq.${id}&lyrics=${unchanged}`, {
        method: 'PATCH',
        body: JSON.stringify({ lyrics: linesToText(lines) }),
      }).catch(() => {});
    }
    return json({ status: 'done', lines });
  } catch (err) {
    const retry = !(err instanceof LyricsError) || err.retry;
    // Gemini's and the database's own words stay in the server's log
    console.error('lyrics: track', id, retry ? 'will be tried again:' : 'failed:', err?.message || err);
    await release({ lyrics_status: retry ? 'none' : 'failed' }).catch(() => {});
    return retry ? json({ status: 'none', error: 'busy' }, 503) : json({ status: 'failed' });
  }
}

/** The track's file as a stream of known length; LyricsError (not to retry) when it is missing */
async function openAudio(env, source) {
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
