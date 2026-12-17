// POST /api/lyrics-queue-run — times the next track waiting in the studio's
// queue (cloudflare/lyrics_queue.js): the first sent, timed by Gemini as when
// the admin asks (functions/api/lyrics.js timeTrack), and its entry says how
// it went, so the admin finds it among "ready to look over" in the studio.
//
// Who may: this repository's own workflow only (.github/workflows/
// lyrics-queue.yml, run on main), proving who it is with GitHub's OpenID
// Connect token (cloudflare/github-oidc.js); no secret is kept anywhere.
// 403 for anyone else.
//
// Timing takes a minute or more, and the work stops when the caller hangs up:
// the answer is streamed, an empty line every 15 seconds while Gemini is at
// it, then one line of JSON:
//   { id, state: 'done' | 'waiting' | 'failed' | 'removed', why?, lines?, next, waiting }
//   { id: null, next: false, waiting: 0 }   nothing waiting
// next: another is waiting and may be timed now (false when Gemini was busy).
// (tests: scripts/site/lyrics_queue.test.mjs)
import { json } from '../../cloudflare/server-api.js';
import { githubWorkflowCaller } from '../../cloudflare/github-oidc.js';
import { QUEUE_TRIES, dropEntry, putEntry, readEntry, readQueue } from '../../cloudflare/lyrics_queue.js';
import { timeTrack } from './lyrics.js';

export const WORKFLOW = {
  audience: 'soutalahzan-lyrics-queue',
  repository: 'zafirai121/sout_al_ahzan_web',
  workflow: '.github/workflows/lyrics-queue.yml',
  ref: 'refs/heads/main',
};
/** Who the queue times as: the admin's own requests (no daily limit, timed again when timed) */
export const RUNNER = { uid: 'lyrics-queue', isAdmin: true };
export const KEEPALIVE_MS = 15 * 1000;

/** What a timing's answer (status, body) means for the entry that was [tries] times busy before */
export function outcomeOf(status, body, tries) {
  if (status === 200 && body.status === 'done' && !body.error) return { state: 'done', lines: body.lines?.length ?? 0 };
  // Not timed (lines timed before stay as they were)
  if (status === 200) return { state: 'failed', why: 'failed' };
  if (status === 404) return { state: 'removed' };
  if (status === 413) return { state: 'failed', why: 'too-long' };
  if (status === 422) return { state: 'failed', why: body.error === 'no text' ? 'words' : 'file' };
  // Being timed by another request this minute: tried again on the next round
  if (status === 202) return { state: 'waiting', tries, stop: true };
  // Gemini or the database busy: so many tries, the rest of the queue on the next round
  if (status >= 500) {
    const more = tries + 1;
    return more >= QUEUE_TRIES ? { state: 'failed', why: 'busy', tries: more } : { state: 'waiting', tries: more, stop: true };
  }
  return { state: 'failed', why: 'unavailable' };
}

/** Times the first waiting track; [time]: how a track is timed (timeTrack) */
export async function runNext(env, time = timeTrack) {
  const waiting = (await readQueue(env.R2)).filter((entry) => entry.state === 'waiting');
  const entry = waiting[0];
  if (!entry) return { id: null, next: false, waiting: 0 };

  const res = await time(env, entry.id, RUNNER, true);
  const body = await res.json().catch(() => ({}));
  const outcome = outcomeOf(res.status, body, entry.tries);

  if (outcome.state === 'removed') await dropEntry(env.R2, entry.id);
  // Taken off while Gemini was at it (timed by hand, or looked over): left off
  else if (await readEntry(env.R2, entry.id)) {
    await putEntry(env.R2, { id: entry.id, state: outcome.state, at: entry.at, tries: outcome.tries ?? entry.tries, error: outcome.why, lines: outcome.lines });
  }

  const left = waiting.length - 1 + (outcome.state === 'waiting' ? 1 : 0);
  const said = { id: entry.id, state: outcome.state };
  if (outcome.why) said.why = outcome.why;
  if (outcome.lines != null) said.lines = outcome.lines;
  return { ...said, next: !outcome.stop && left > 0, waiting: left };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.GEMINI_API_KEY || !env.R2) return json({ error: 'server not configured' }, 500);
  if (!(await githubWorkflowCaller(request, WORKFLOW))) return json({ error: 'forbidden' }, 403);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const line = (text) => writer.write(new TextEncoder().encode(`${text}\n`)).catch(() => {});
  const beat = setInterval(() => line(''), KEEPALIVE_MS);
  const work = runNext(env)
    .catch((err) => {
      console.error('lyrics-queue-run:', err?.message || err);
      return { error: 'run failed', next: false };
    })
    .then(async (result) => {
      clearInterval(beat);
      await line(JSON.stringify(result));
      await writer.close().catch(() => {});
    });
  context.waitUntil?.(work);
  return new Response(readable, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}
