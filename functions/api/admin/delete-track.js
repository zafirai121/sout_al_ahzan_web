// POST /api/admin/delete-track  { "id": 123 } — the site's owner (the admin role) only.
// Deletes a track for good (cloudflare/copies.js, removeTrack): its own details
// kept in the bucket first (backups/removed-tracks/: the track's, no account's,
// no likes or playlists), its likes, comments and lyrics waiting for review gone
// with it, it taken out of the playlists holding it (nothing else in them
// changed), then its file, its MP3 or AAC pair and its cover with their small
// copies, each only when no other track, reciter or account points to it.
// The library's files are made again within minutes (the change mark), and the
// cached "new releases" cards dropped.
import { json, getCaller, db } from '../../../cloudflare/server-api.js';
import { movePlaylists, removeTrack, trackRecord } from '../../../cloudflare/copies.js';
import { dropCards } from '../../../cloudflare/new-releases.js';

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.R2) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  if (!caller.isAdmin) return json({ error: 'forbidden' }, 403);

  const { id } = await request.json().catch(() => ({}));
  const trackId = Number(id);
  if (!Number.isInteger(trackId) || trackId <= 0) return json({ error: 'invalid id' }, 400);

  try {
    const read = await db(env, `audio_library?select=*&id=eq.${trackId}`);
    if (!read.ok) {
      console.error('delete-track: read failed', read.status, await read.text().catch(() => ''));
      return json({ error: 'database read failed' }, 502);
    }
    const [row] = await read.json();
    if (!row) return json({ error: 'track not found' }, 404);

    const done = await removeTrack(env, row, null, { record: trackRecord(row) });
    if (done.refused) {
      // The database's own words stay in the server's log, never in the answer
      console.error('delete-track: refused', done.refused);
      return json({ error: 'database delete failed' }, 502);
    }
    // Gone already: a playlist left holding it is said, not a failure
    const playlists = await movePlaylists(env, trackId, null).catch((e) => {
      console.error('delete-track: playlists', String(e?.message ?? e));
      return null;
    });
    await dropCards(request);
    return json({ deleted: trackId, likes: done.likes, filesRemoved: done.removed, playlists });
  } catch (e) {
    console.error('delete-track: failed', String(e?.message ?? e));
    return json({ error: 'delete failed' }, 502);
  }
}
