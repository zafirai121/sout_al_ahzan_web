// Removing a track that is a copy of another (or a short clip), for the
// library's upkeep (functions/api/admin/library.js) and the site's owner
// (functions/api/admin/copy.js): the row kept in the bucket first, its likes
// and listens moved to the one kept, the row gone, then its file and cover
// when no other track or reciter uses them.
import { db, quotedList } from './server-api.js';
import { BUCKET_HOSTS, bucketKeyOf, playlistAfter, playlistWithout } from './recordings.js';
import { thumbKeys } from './thumbs.js';
import { pairToRemove } from './aac96.js';

const AS_JSON = { httpMetadata: { contentType: 'application/json' } };

// A bucket key as a link may write it: as is, each part encoded (encodeURIComponent),
// encoded as a whole address (encodeURI: some marks left as they are), only its spaces
// encoded, or encoded in small letters (%d8 for %D8). The library holds several of these
// (Arabic names and spaces as is in some links, encoded in others), so a file is found
// used however its link was written.
export function keyForms(key) {
  const text = String(key);
  const encoded = text.split('/').map(encodeURIComponent).join('/');
  const small = (s) => s.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
  return [...new Set([text, encoded, encodeURI(text), text.replace(/ /g, '%20'), small(encoded), small(encodeURI(text))])];
}

// Links in groups short enough for one request's address (a list goes twice in the tracks' one)
const MOST_IN_A_LIST = 2500;
function inGroups(links) {
  const groups = [];
  let group = [];
  let size = 0;
  for (const link of links) {
    const length = encodeURIComponent(quotedList([link])).length + 3;
    if (group.length && size + length > MOST_IN_A_LIST) { groups.push(group); group = []; size = 0; }
    group.push(link);
    size += length;
  }
  if (group.length) groups.push(group);
  return groups;
}

// Whether any track (its file or cover), reciter's picture or account's picture points to
// this key, however the link is written; when a question fails, it is taken as used (kept)
export async function usedElsewhere(env, key, ...links) {
  const variants = [...new Set([...BUCKET_HOSTS.flatMap((h) => keyForms(key).map((form) => `https://${h}/${form}`)), ...links.filter(Boolean)])];
  for (const group of inGroups(variants)) {
    const list = quotedList(group);
    const asked = await Promise.all([
      db(env, `audio_library?select=id&or=${encodeURIComponent(`(file_url.in.(${list}),image_url.in.(${list}))`)}&limit=1`),
      db(env, `reciters?select=id&image_url=in.${encodeURIComponent(`(${list})`)}&limit=1`),
      db(env, `profiles?select=id&avatar_url=in.${encodeURIComponent(`(${list})`)}&limit=1`),
    ]);
    if (asked.some((res) => !res.ok)) return true; // when unsure, kept
    for (const res of asked) if ((await res.json()).length > 0) return true;
  }
  return false;
}

// What is never a track's own file to delete with it, whatever a row points to
export const NOT_A_TRACKS_FILE = /^(thumbs|backups|library|site|cutouts)\//;

/**
 * A track's own details for its backup in the bucket (public while backups/ stays
 * there): who uploaded or changed it, or any account, left out.
 */
export function trackRecord(row) {
  return Object.fromEntries(Object.entries(row || {}).filter(([column]) => !/(^|_)user(_|$)|_by$|email|account|profile/i.test(column)));
}

/**
 * Removes [row]: a copy of [kept] (its likes and listens go to it), or a clip
 * or a track deleted for good when [kept] is null (its likes go).
 * [record]: what of the row is kept in the bucket first (the whole row when not
 * given). { likes, files, removed } as done (removed: the files' keys, their
 * small copies aside), or { refused }.
 */
export async function removeTrack(env, row, kept, { record } = {}) {
  const id = row.id;
  const keep = kept?.id ?? null;
  // The row as it was, kept in the bucket first
  await env.R2.put(`backups/removed-tracks/${new Date().toISOString().slice(0, 10)}/${id}.json`,
    JSON.stringify({ removed: record ?? row, keptInstead: keep, at: new Date().toISOString() }), AS_JSON);
  // Likes: to the one kept (each listener once), else gone
  const likes = await db(env, `favorites?select=user_id&poem_id=eq.cloud_${id}`);
  const likers = likes.ok ? (await likes.json()).map((l) => l.user_id) : [];
  if (keep != null && likers.length) {
    const add = await db(env, 'favorites?on_conflict=user_id,poem_id', {
      method: 'POST',
      headers: { prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(likers.map((u) => ({ user_id: u, poem_id: `cloud_${keep}` }))),
    });
    if (!add.ok) return { refused: `likes not moved: ${await add.text()}` };
  }
  // Its listens counted for the one kept
  if (keep != null && row.listen_count) {
    kept.listen_count = (kept.listen_count || 0) + row.listen_count;
    await db(env, `audio_library?id=eq.${keep}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ listen_count: kept.listen_count }) });
  }
  const del = await db(env, `audio_library?id=eq.${id}`, { method: 'DELETE' });
  if (!del.ok) return { refused: `delete failed: ${await del.text()}` };
  // Its likes once it is gone (so a refusal above leaves them as they were); with nothing kept
  // instead, asked to go even when they could not be counted
  if (likers.length || keep == null) await db(env, `favorites?poem_id=eq.cloud_${id}`, { method: 'DELETE', headers: { prefer: 'return=minimal' } });
  // Its file and cover, when no other track uses them
  const files = [];
  for (const link of [row.file_url, row.image_url]) {
    const key = bucketKeyOf(link);
    if (!key || NOT_A_TRACKS_FILE.test(key) || files.includes(key)) continue;
    if (await usedElsewhere(env, key, link)) continue;
    files.push(key, ...thumbKeys(key));
    // Its MP3 kept beside its AAC copy, or the copy made of it (./aac96.js), unless another track uses that
    for (const other of await pairToRemove(env.R2, key)) if (!(await usedElsewhere(env, other))) files.push(other);
  }
  if (files.length) await env.R2.delete(files);
  const removed = files.filter((k) => !k.startsWith('thumbs/'));
  return { likes: likers.length, files: removed.length, removed };
}

/**
 * The playlists holding [gone], given [keep] in its place (or, [keep] null, with
 * it taken out and nothing else changed); how many changed. A playlist is one
 * account's: it is changed by its account and its id together, since two
 * accounts' playlists may have the same id.
 */
export async function movePlaylists(env, gone, keep) {
  let changed = 0;
  for (let offset = 0; ; offset += 1000) {
    // In one order whole (an id alone may be two accounts'), so no page skips or repeats one
    const res = await db(env, `user_playlists?select=id,user_id,tracks&order=user_id,id&offset=${offset}&limit=1000`);
    if (!res.ok) throw new Error(`user_playlists: ${res.status}`);
    const page = await res.json();
    for (const p of page) {
      const tracks = keep == null ? playlistWithout(p.tracks, gone) : playlistAfter(p.tracks, gone, keep);
      if (!tracks) continue;
      const whose = p.user_id == null ? 'user_id=is.null' : `user_id=eq.${encodeURIComponent(p.user_id)}`;
      // The row changed sent back (PostgREST sends nothing back unless asked), so only a real change is counted
      const saved = await db(env, `user_playlists?${whose}&id=eq.${encodeURIComponent(p.id)}&select=id`, {
        method: 'PATCH', headers: { prefer: 'return=representation' }, body: JSON.stringify({ tracks }),
      });
      if (saved.ok && (await saved.json().catch(() => [])).length === 1) changed++;
    }
    if (page.length < 1000) return changed;
  }
}
