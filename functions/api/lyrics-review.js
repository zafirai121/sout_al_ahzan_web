// /api/lyrics-review — the admin's review of the words listeners sent
// (functions/api/lyrics-submit.js). The admin only, as the server knows the
// caller (app_metadata.role): 401 not signed in, 403 anyone else.
//
// GET   the sendings waiting, the oldest first (100 at most):
//       200 { items: [{ id, trackId, title, reciter, currentLyrics, lyricsText, sourceUrl, createdAt }] }
//
// POST  { "id": 7, "action": "approve" | "reject", "editedText"?: "..." }
//       approve: the track's `lyrics` become editedText (when given) or the
//         words sent, cleaned as plain text, and what was timed from the old
//         ones is put away, so they are timed again from these
//         → 200 { status: 'approved', trackId }
//       reject → 200 { status: 'rejected' }
//       Either way the sending is marked with when and by whom; one already
//       reviewed → 409 { error: 'already reviewed' }; none → 404.
// (tests: scripts/site/synced_lyrics.test.mjs)
import { json, getCaller, db } from '../../cloudflare/server-api.js';
import { cleanLyricsText, newWords, textProblem } from '../../cloudflare/lyrics_submit.js';

const noStore = (res) => {
  res.headers.set('cache-control', 'no-store');
  return res;
};

/** The caller when they are the admin, else the answer to give */
async function admin(request, env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return { refused: json({ error: 'server not configured' }, 500) };
  const caller = await getCaller(request);
  if (!caller) return { refused: json({ error: 'not signed in' }, 401) };
  if (!caller.isAdmin) return { refused: json({ error: 'admin only' }, 403) };
  return { caller };
}

export async function onRequestGet({ request, env }) {
  const { caller, refused } = await admin(request, env);
  if (!caller) return noStore(refused);
  const res = await db(env, 'pending_lyrics?status=eq.pending&order=created_at.asc&limit=100'
    + '&select=id,track_id,lyrics_text,source_url,created_at,track:audio_library(title,reciter_name,lyrics)');
  if (!res.ok) {
    console.error('lyrics-review: read failed', res.status);
    return noStore(json({ error: 'database read failed' }, 502));
  }
  const items = (await res.json()).map((row) => ({
    id: row.id,
    trackId: row.track_id,
    title: row.track?.title ?? '',
    reciter: row.track?.reciter_name ?? '',
    currentLyrics: row.track?.lyrics ?? '',
    lyricsText: row.lyrics_text,
    sourceUrl: row.source_url,
    createdAt: row.created_at,
  }));
  return noStore(json({ items }));
}

export async function onRequestPost({ request, env }) {
  const { caller, refused } = await admin(request, env);
  if (!caller) return refused;

  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isSafeInteger(id) || id < 1) return json({ error: 'invalid id' }, 400);
  if (body.action !== 'approve' && body.action !== 'reject') return json({ error: 'invalid action' }, 400);

  const found = await db(env, `pending_lyrics?id=eq.${id}&select=id,track_id,lyrics_text,status`);
  if (!found.ok) {
    console.error('lyrics-review: read failed', found.status);
    return json({ error: 'database read failed' }, 502);
  }
  const [sent] = await found.json();
  if (!sent) return json({ error: 'not found' }, 404);
  if (sent.status !== 'pending') return json({ error: 'already reviewed' }, 409);

  let text = '';
  if (body.action === 'approve') {
    text = cleanLyricsText(typeof body.editedText === 'string' ? body.editedText : sent.lyrics_text);
    const problem = textProblem(text);
    if (problem) return json({ error: problem }, 400);
  }

  // Marked first, only while still waiting: two reviews of the same sending can't both pass
  const marked = await db(env, `pending_lyrics?id=eq.${id}&status=eq.pending`, {
    method: 'PATCH',
    body: JSON.stringify({ status: body.action === 'approve' ? 'approved' : 'rejected', reviewed_at: new Date().toISOString(), reviewed_by: caller.uid }),
  });
  if (!marked.ok) {
    console.error('lyrics-review: mark failed', marked.status);
    return json({ error: 'database update failed' }, 502);
  }
  if (!(await marked.json()).length) return json({ error: 'already reviewed' }, 409);
  if (body.action === 'reject') return json({ status: 'rejected' });

  const saved = await db(env, `audio_library?id=eq.${sent.track_id}`, { method: 'PATCH', body: JSON.stringify(newWords(text)) });
  if (!saved.ok || !(await saved.json()).length) {
    console.error('lyrics-review: track update failed', saved.status);
    // Waiting again, so it can be approved once the track can be written
    await db(env, `pending_lyrics?id=eq.${id}&status=eq.approved`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'pending', reviewed_at: null, reviewed_by: null }),
    }).catch(() => {});
    return json({ error: 'database update failed' }, 502);
  }
  return json({ status: 'approved', trackId: sent.track_id });
}
