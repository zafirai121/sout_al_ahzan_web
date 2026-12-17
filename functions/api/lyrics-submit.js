// POST /api/lyrics-submit { "trackId": 123, "lyricsText": "...", "sourceUrl"?: "https://..." }
// A track's words, sent by a signed-in account (not a guest) from the lyrics
// view: kept as plain text (cloudflare/lyrics_submit.js).
//
//   the admin (as the server knows the caller): the track's `lyrics` become
//       these words at once, and what was timed from the old ones is put
//       away, so they are timed again from these → 200 { status: 'applied' }
//   anyone else: kept in pending_lyrics until the admin approves or rejects
//       them (functions/api/lyrics-review.js) → 201 { status: 'pending' };
//       ten a day per account → 429 { error: 'daily limit reached' }
//
//   400 invalid id / text too short / text too long / bad source url ·
//   401 not signed in · 403 guest · 404 no such track (or not public, but to
//   its uploader and the admin)
// (tests: scripts/site/synced_lyrics.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { isValidId } from '../../cloudflare/seo.js';
import { SUBMITS_PER_DAY, cleanLyricsText, cleanSourceUrl, newWords, textProblem } from '../../cloudflare/lyrics_submit.js';

const DAY = 24 * 60 * 60 * 1000;

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  if (caller.isAnonymous) return json({ error: 'guest accounts cannot send lyrics' }, 403);

  const body = await request.json().catch(() => ({}));
  const id = String(body.trackId ?? body.id ?? '');
  if (!isValidId(id)) return json({ error: 'invalid id' }, 400);
  const text = cleanLyricsText(body.lyricsText);
  const problem = textProblem(text);
  if (problem) return json({ error: problem }, 400);
  const sourceUrl = cleanSourceUrl(body.sourceUrl);
  if (sourceUrl === undefined) return json({ error: 'bad source url' }, 400);

  const found = await db(env, `audio_library?id=eq.${id}&select=id,status,user_id`);
  if (!found.ok) {
    console.error('lyrics-submit: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [track] = await found.json();
  if (!track || (track.status !== 'public' && !caller.isAdmin && track.user_id !== caller.uid)) {
    return json({ error: 'track not found' }, 404);
  }

  if (caller.isAdmin) {
    const saved = await db(env, `audio_library?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify(newWords(text)) });
    if (!saved.ok) {
      console.error('lyrics-submit: save failed', saved.status);
      return json({ error: 'database update failed' }, 502);
    }
    return json({ status: 'applied' });
  }

  // So many a day per account (the table's own rule refuses more too)
  const since = new Date(Date.now() - DAY).toISOString();
  const recent = await db(env, `pending_lyrics?submitted_by=eq.${caller.uid}&created_at=gt.${encodeURIComponent(since)}&select=id&limit=${SUBMITS_PER_DAY}`);
  if (!recent.ok) {
    console.error('lyrics-submit: count failed', recent.status);
    return json({ error: 'database read failed' }, 502);
  }
  if ((await recent.json()).length >= SUBMITS_PER_DAY) return json({ error: 'daily limit reached' }, 429);

  const kept = await db(env, 'pending_lyrics', {
    method: 'POST',
    headers: { prefer: 'return=minimal' },
    body: JSON.stringify({ track_id: Number(id), submitted_by: caller.uid, lyrics_text: text, source_url: sourceUrl }),
  });
  if (!kept.ok) {
    console.error('lyrics-submit: insert failed', kept.status);
    return json({ error: 'database update failed' }, 502);
  }
  return json({ status: 'pending' }, 201);
}
