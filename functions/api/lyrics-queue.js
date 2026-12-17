// /api/lyrics-queue — the tracks the admin sent to Gemini from the studio
// (/studio) to be timed in the background (cloudflare/lyrics_queue.js), so the
// admin may go on to the next track instead of waiting on each. The admin's
// only, as the server knows the caller (401 not signed in · 403 anyone else).
//
// GET    /api/lyrics-queue
//        200 { tracks: [{ id, state: 'waiting' | 'done' | 'failed', at, error?, lines? }] }
//        the first sent first
// POST   /api/lyrics-queue { "id": 123, "text": "..." }
//        sends the track with these words: they become its words when they
//        are new (and what was timed from the old ones is put away, as when the
//        words are changed); the same words keep the lines there until Gemini's
//        come. Sent again: waits again (in its place when it was waiting).
//        200 { status: 'queued', at } · 400 invalid id / text too short / too
//        long · 404 no such track · 413 longer than an hour
// DELETE /api/lyrics-queue?id=123
//        takes it off (looked over, sent by mistake): 200 { status: 'removed' }
//
// The workflow times them: functions/api/lyrics-queue-run.js.
// (tests: scripts/site/lyrics_queue.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { isValidId } from '../../cloudflare/seo.js';
import { cleanLyricsText, newWords, textProblem } from '../../cloudflare/lyrics_submit.js';
import { durationSeconds, tooLong } from '../../cloudflare/lyrics.js';
import { dropEntry, putEntry, readEntry, readQueue } from '../../cloudflare/lyrics_queue.js';

const noStore = (res) => {
  res.headers.set('cache-control', 'no-store');
  return res;
};

/** null when the caller is the admin and the server can keep a queue; else what is answered */
async function refused(request, env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.GEMINI_API_KEY || !env.R2) return json({ error: 'server not configured' }, 500);
  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  if (!caller.isAdmin) return json({ error: 'admin only' }, 403);
  return null;
}

export async function onRequestGet({ request, env }) {
  const no = await refused(request, env);
  if (no) return no;
  // How many times Gemini was busy for each is the workflow's own counting
  const tracks = (await readQueue(env.R2)).map(({ id, state, at, error, lines }) => ({ id, state, at, ...(error ? { error } : {}), ...(lines != null ? { lines } : {}) }));
  return noStore(json({ tracks }));
}

export async function onRequestPost({ request, env }) {
  const no = await refused(request, env);
  if (no) return no;

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? body.trackId ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  const text = cleanLyricsText(body.text);
  const problem = textProblem(text);
  if (problem) return json({ error: problem }, 400);

  const found = await db(env, `audio_library?id=eq.${id}&select=id,duration,lyrics`);
  if (!found.ok) {
    console.error('lyrics-queue: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [track] = await found.json();
  if (!track) return json({ error: 'track not found' }, 404);
  const seconds = durationSeconds(track.duration);
  if (seconds && tooLong(seconds, 0, true)) return json({ error: 'track too long' }, 413);

  // New words are its words from now on; the same words keep what was timed until Gemini's lines come
  if (cleanLyricsText(track.lyrics) !== text) {
    const saved = await db(env, `audio_library?id=eq.${id}&select=id`, { method: 'PATCH', body: JSON.stringify(newWords(text)) });
    if (!saved.ok) {
      console.error('lyrics-queue: save failed', saved.status);
      return json({ error: 'database update failed' }, 502);
    }
  }

  const there = await readEntry(env.R2, id);
  const at = there?.state === 'waiting' ? there.at : new Date().toISOString();
  await putEntry(env.R2, { id, state: 'waiting', at });
  return json({ status: 'queued', at });
}

export async function onRequestDelete({ request, env }) {
  const no = await refused(request, env);
  if (no) return no;
  const id = new URL(request.url).searchParams.get('id');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  await dropEntry(env.R2, id);
  return json({ status: 'removed' });
}
