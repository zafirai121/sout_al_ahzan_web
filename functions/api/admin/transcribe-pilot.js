// /api/admin/transcribe-pilot — phase 1 of searching by a line of a poem:
// Gemini hears a few tracks for search only (cloudflare/transcribe.js), so
// the admin can see how well they find their track before anything more is
// built (/admin/transcribe works the numbers out).
//
// GET  → { tracks, library, models }: the tracks tried, those whose words a
//        person wrote (with them) and the 20 most heard with none written,
//        and the library's size ({ tracks, minutes }) to reckon the space
// POST { id, model } → one track heard by [model] (one of SEARCH_MODELS).
//        Hearing a track takes a minute or more, and Cloudflare drops an
//        answer that stays silent too long: the answer is streamed, an empty
//        line every 15 seconds while Gemini is at it, then one line of JSON:
//          { id, model, lines, ms, usage }
//          { id, model, error: 'quota' | 'busy' | 'failed' | 'too long' | 'file', why }
//
// The admin's only, as the server knows the caller: 401 when not signed in,
// 403 for anyone else. Nothing is kept: not in the database (the tracks'
// rows are only read), nor in the bucket (its files are public, at
// soutalahzan.com/<key>); the admin's browser keeps the answers.
// (tests: scripts/site/transcribe_pilot.test.mjs)
import { json, getCaller, db } from '../../../cloudflare/server-api.js';
import { isValidId } from '../../../cloudflare/seo.js';
import { LyricsError, MAX_SECONDS, askAboutAudio, audioSource, durationSeconds, tooLong } from '../../../cloudflare/lyrics.js';
import { SEARCH_MODELS, heardLines, transcribeRequest } from '../../../cloudflare/transcribe.js';
import { openAudio } from '../lyrics.js';

export const POPULAR = 20;
export const KEEPALIVE_MS = 15 * 1000;
const PAGE = 1000;
const MAX_PAGES = 40;

const noStore = (res) => {
  res.headers.set('cache-control', 'no-store');
  return res;
};

/** The caller when it is the admin; else the answer to give (401 / 403) */
async function adminOnly(request) {
  const caller = await getCaller(request);
  if (!caller) return { refused: json({ error: 'not signed in' }, 401) };
  if (!caller.isAdmin) return { refused: json({ error: 'admin only' }, 403) };
  return { caller };
}

const rowsOf = async (env, path) => {
  const res = await db(env, path);
  if (!res.ok) throw new Error(`read ${res.status}`);
  return res.json();
};

const trackOf = (row, written) => ({
  id: row.id,
  title: row.title || '',
  reciter: row.reciter_name || '',
  seconds: durationSeconds(row.duration) || null,
  ...(written ? { lyrics: row.lyrics } : {}),
});

/** The public tracks' count and minutes, read a page at a time */
async function librarySize(env) {
  let tracks = 0;
  let seconds = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await rowsOf(env, `audio_library?status=eq.public&select=duration&order=id.asc&limit=${PAGE}&offset=${page * PAGE}`);
    tracks += rows.length;
    for (const row of rows) seconds += durationSeconds(row.duration) || 0;
    if (rows.length < PAGE) break;
  }
  return { tracks, minutes: Math.round(seconds / 60) };
}

export async function onRequestGet({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'server not configured' }, 500);
  const { refused } = await adminOnly(request);
  if (refused) return noStore(refused);
  try {
    const [written, popular, library] = await Promise.all([
      rowsOf(env, 'audio_library?status=eq.public&lyrics=not.is.null&lyrics=neq.&select=id,title,reciter_name,duration,lyrics&order=id.asc&limit=30'),
      rowsOf(env, 'audio_library?status=eq.public&or=(lyrics.is.null,lyrics.eq.)&select=id,title,reciter_name,duration&order=listen_count.desc.nullslast,id.desc&limit=80'),
      librarySize(env),
    ]);
    // The most heard of a usual length (known, and no longer than a track timed on request)
    const heardMost = popular
      .filter((row) => {
        const s = durationSeconds(row.duration);
        return s > 0 && s <= MAX_SECONDS;
      })
      .slice(0, POPULAR);
    return noStore(json({
      tracks: [...written.map((r) => trackOf(r, true)), ...heardMost.map((r) => trackOf(r, false))],
      library,
      models: SEARCH_MODELS,
    }));
  } catch (err) {
    console.error('transcribe-pilot: list failed', err?.message || err);
    return noStore(json({ error: 'database read failed' }, 502));
  }
}

/** What a failure is called for the admin; Gemini's 429 is the day's quota spent (or a minute's) */
export function failureOf(err) {
  const why = String(err?.message || err).slice(0, 200);
  if (err instanceof LyricsError) {
    if (/: 429$/.test(why)) return { error: 'quota', why };
    return { error: err.retry ? 'busy' : 'failed', why };
  }
  return { error: 'busy', why };
}

/** Hears track [row] with [model]; the one JSON line answered */
export async function hearTrack(env, id, row, model) {
  const source = audioSource(row.file_url);
  if (!source) return { id, model, error: 'file', why: 'unsupported file' };
  const seconds = durationSeconds(row.duration);
  if (seconds && tooLong(seconds, 0, true)) return { id, model, error: 'too long' };
  try {
    const audio = await openAudio(env, source);
    if (!seconds && tooLong(null, audio.size, true)) {
      audio.cancel();
      return { id, model, error: 'too long' };
    }
    // Streamed from the bucket to Google, never held whole
    const { readable, writable } = new FixedLengthStream(audio.size);
    audio.stream.pipeTo(writable).catch(() => {});
    const started = Date.now();
    const { value, usage } = await askAboutAudio({
      apiKey: env.GEMINI_API_KEY,
      model,
      request: (fileUri, fileType) => transcribeRequest(model, fileUri, fileType),
      body: readable,
      size: audio.size,
      mimeType: audio.mimeType,
      name: `track-${id}`,
    });
    const kept = usage
      ? Object.fromEntries(['promptTokenCount', 'candidatesTokenCount', 'thoughtsTokenCount', 'totalTokenCount']
        .filter((k) => Number.isFinite(usage[k])).map((k) => [k, usage[k]]))
      : null;
    return { id, model, lines: heardLines(value), ms: Date.now() - started, usage: kept };
  } catch (err) {
    // The step and Google's status only (never a key): to the server's log, and to the admin
    const failure = failureOf(err);
    console.error('transcribe-pilot: track', id, model, failure.why);
    return { id, model, ...failure };
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.GEMINI_API_KEY || !env.R2) return json({ error: 'server not configured' }, 500);
  const { refused } = await adminOnly(request);
  if (refused) return noStore(refused);

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  const model = String(body.model ?? '');
  if (!SEARCH_MODELS.includes(model)) return json({ error: 'unknown model' }, 400);

  const found = await db(env, `audio_library?id=eq.${id}&select=file_url,duration`);
  if (!found.ok) return json({ error: 'database read failed' }, 502);
  const [row] = await found.json();
  if (!row) return json({ error: 'track not found' }, 404);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const line = (text) => writer.write(new TextEncoder().encode(`${text}\n`)).catch(() => {});
  const beat = setInterval(() => line(''), KEEPALIVE_MS);
  const work = hearTrack(env, Number(id), row, model).then(async (result) => {
    clearInterval(beat);
    await line(JSON.stringify(result));
    await writer.close().catch(() => {});
  });
  context.waitUntil?.(work);
  return new Response(readable, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}
