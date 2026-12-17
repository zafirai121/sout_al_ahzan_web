// POST /api/lyrics-timing { "id": 123, "text": "...", "lines": [{ "time": 12.3, "text": "..." }] }
// The admin's own timing, from the studio (/studio): the admin listened to the
// track and tapped each line as it started. The track's words become [text]
// (kept as plain text, cloudflare/lyrics_submit.js) and its timed lines these,
// each a line of [text] (cloudflare/lyrics.js lyricUnits), in the order sung.
// lyrics_sync_source 'manual': Gemini does not time them again
// (functions/api/lyrics.js gives them as they are), unless the admin asks it to;
// a track sent to Gemini's queue (functions/api/lyrics-queue.js) is taken off it.
//
//   200 { status: 'done', lines, source: 'manual', text }
//   400 invalid id / text too short / text too long / bad lines (a line not in
//       the text, no time, times going back or past the end of the track) ·
//   401 not signed in · 403 not the admin · 404 no such track
// (tests: scripts/site/lyrics_studio.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { isValidId } from '../../cloudflare/seo.js';
import { cleanLyricsText, textProblem } from '../../cloudflare/lyrics_submit.js';
import { MANUAL, durationSeconds, lyricUnits, manualLines } from '../../cloudflare/lyrics.js';
import { dropEntry } from '../../cloudflare/lyrics_queue.js';

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  // The admin, as the server knows the caller (whatever the page says)
  if (!caller.isAdmin) return json({ error: 'admin only' }, 403);

  const body = await request.json().catch(() => ({}));
  const id = String(body.id ?? body.trackId ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  const text = cleanLyricsText(body.text);
  const problem = textProblem(text);
  if (problem) return json({ error: problem }, 400);

  const found = await db(env, `audio_library?id=eq.${id}&select=id,duration`);
  if (!found.ok) {
    console.error('lyrics-timing: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [track] = await found.json();
  if (!track) return json({ error: 'track not found' }, 404);

  const lines = manualLines(body.lines, lyricUnits(text), durationSeconds(track.duration));
  if (!lines) return json({ error: 'bad lines' }, 400);

  // Whatever was there: a timing on its way to Gemini gives its lock back only
  // while the row is still 'processing' (functions/api/lyrics.js), so it
  // leaves these as they are
  const saved = await db(env, `audio_library?id=eq.${id}&select=id`, {
    method: 'PATCH',
    body: JSON.stringify({
      lyrics: text,
      synced_lyrics: lines,
      lyrics_status: 'done',
      lyrics_updated_at: new Date().toISOString(),
      lyrics_sync_source: MANUAL,
    }),
  });
  if (!saved.ok) {
    console.error('lyrics-timing: save failed', saved.status);
    return json({ error: 'database update failed' }, 502);
  }
  if (!(await saved.json()).length) return json({ error: 'track not found' }, 404);
  // Timed by hand: off the studio's queue for Gemini (cloudflare/lyrics_queue.js), if it was there
  if (env.R2) await dropEntry(env.R2, id).catch(() => {});
  return json({ status: 'done', lines, source: MANUAL, text });
}
