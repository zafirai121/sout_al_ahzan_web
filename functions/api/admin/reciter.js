// POST /api/admin/reciter — the site's owner (the admin role) only:
//   { action: 'photo', id, imageUrl } → the reciter's photo (null: none); their tracks' covers stay as they are
//   { action: 'merge', from, into }   → reciter [from]'s page merged into [into]'s: its tracks (on its page, or
//                                       carrying only its name) go there under [into]'s name, its name becomes
//                                       one of [into]'s (cloudflare/reciters.js), so no page is made for it
//                                       again, and its row is removed. The row and its tracks as they were are
//                                       kept in the bucket first (backups/reciters/merge-….json)
//   { action: 'empty-check', id }     → whether reciter [id]'s page may be deleted: { reciter, empty, followers,
//                                       deletable }. Never «مجهول»'s (UNKNOWN_PAGE), nor one any track is on or
//                                       carries the name of (or a name that goes to it)
//   { action: 'delete-empty', id, followers } → that page deleted, when it still may be and has no more
//                                       followers than [followers] (the count the owner was shown): its row
//                                       kept in the bucket first (backups/reciters/deleted-….json: the page's
//                                       name and photo, no account), its follows, the names that went to it,
//                                       its row, then its photo (with its small copies) when no track, reciter
//                                       or account points to it, and its cut-out photo
import { json, getCaller, db, isOwnImageUrl } from '../../../cloudflare/server-api.js';
import {
  ALIASES_KEY, NOT_A_RECITER, aliasesAfterMerge, aliasesWithout, readAliases, reciterKey,
} from '../../../cloudflare/reciters.js';
import { NOT_A_TRACKS_FILE, usedElsewhere } from '../../../cloudflare/copies.js';
import { bucketKeyOf } from '../../../cloudflare/recordings.js';
import { thumbKeys } from '../../../cloudflare/thumbs.js';
import { dropCards } from '../../../cloudflare/new-releases.js';

const AS_JSON = { httpMetadata: { contentType: 'application/json; charset=utf-8' } };
const BATCH = 200;
// «مجهول»: the uploads filed under no reciter, a page of the library's own, never deleted
const UNKNOWN_PAGE = 225;
// The most rows one read gives: a read that fills it may not have seen them all
const ROWS = 1000;
const OWN = 'https://soutalahzan.com/';
const CUTOUTS = 'cutouts/index.json';

const idOf = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

async function reciterRow(env, id) {
  const res = await db(env, `reciters?id=eq.${id}&select=id,name,image_url`);
  if (!res.ok) throw new Error('database read failed');
  const [row] = await res.json();
  return row ?? null;
}

async function photo(env, body) {
  const id = idOf(body.id);
  if (!id) return json({ error: 'invalid id' }, 400);
  if (body.imageUrl !== null && !isOwnImageUrl(body.imageUrl)) return json({ error: 'invalid image url' }, 400);
  const res = await db(env, `reciters?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ image_url: body.imageUrl }) });
  if (!res.ok) return json({ error: 'database update failed', detail: await res.text() }, 502);
  const [reciter] = await res.json();
  return reciter ? json({ reciter }) : json({ error: 'reciter not found' }, 404);
}

async function merge(env, body) {
  const from = idOf(body.from);
  const into = idOf(body.into);
  if (!from || !into || from === into) return json({ error: 'invalid reciters' }, 400);
  const [gone, kept] = await Promise.all([reciterRow(env, from), reciterRow(env, into)]);
  if (!gone || !kept) return json({ error: 'reciter not found' }, 404);
  if (gone.name === NOT_A_RECITER || kept.name === NOT_A_RECITER) return json({ error: 'invalid reciters' }, 400);

  // Its tracks: on its page, or older ones carrying only its name
  const [onPage, byName] = await Promise.all([
    db(env, `audio_library?reciter_id=eq.${from}&select=id,reciter_id,reciter_name`),
    db(env, `audio_library?reciter_id=is.null&reciter_name=eq.${encodeURIComponent(gone.name)}&select=id,reciter_id,reciter_name`),
  ]);
  if (!onPage.ok || !byName.ok) return json({ error: 'database read failed' }, 502);
  const tracks = [...(await onPage.json()), ...(await byName.json())];
  await env.R2.put(`backups/reciters/merge-${from}-into-${into}-${Date.now()}.json`, JSON.stringify({ reciter: gone, into: kept, tracks }), AS_JSON);

  // Its name first, so a track sent meanwhile goes on the page kept
  await env.R2.put(ALIASES_KEY, JSON.stringify(aliasesAfterMerge(await readAliases(env), gone.name, from, into)), AS_JSON);

  const ids = tracks.map((t) => t.id);
  for (let i = 0; i < ids.length; i += BATCH) {
    const res = await db(env, `audio_library?id=in.(${ids.slice(i, i + BATCH).join(',')})`, {
      method: 'PATCH',
      headers: { prefer: 'return=minimal' },
      body: JSON.stringify({ reciter_id: into, reciter_name: kept.name }),
    });
    if (!res.ok) return json({ error: 'tracks update failed', detail: await res.text() }, 502);
  }

  // Its photo goes to the page kept when that one has none
  if (gone.image_url && !kept.image_url) {
    await db(env, `reciters?id=eq.${into}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ image_url: gone.image_url }) });
  }
  const removed = await db(env, `reciters?id=eq.${from}`, { method: 'DELETE', headers: { prefer: 'return=minimal' } });
  if (!removed.ok) return json({ error: 'reciter delete failed', detail: await removed.text() }, 502);
  return json({ merged: { from, into, name: kept.name, tracks: ids.length } });
}

/**
 * What deleting reciter [id]'s page would take: { reciter, empty, followers, protected } (null: no such page).
 * Empty: no track is on it, none carries its name, and none without a page carries a name that would put
 * it there (written otherwise, or merged into it). When a read can't tell, it is not empty.
 */
async function pageState(env, id) {
  const reciter = await reciterRow(env, id);
  if (!reciter) return null;
  const name = (reciter.name || '').trim();
  const key = reciterKey(name) || name;
  const [onPage, byName, unlinked, follows] = await Promise.all([
    db(env, `audio_library?reciter_id=eq.${id}&select=id&limit=1`),
    db(env, `audio_library?reciter_name=eq.${encodeURIComponent(name)}&select=id&limit=1`),
    db(env, `audio_library?reciter_id=is.null&select=reciter_name&limit=${ROWS}`),
    db(env, `follows?followed_reciter_id=eq.${id}&select=follower_id&limit=${ROWS}`),
  ]);
  if (![onPage, byName, unlinked, follows].every((res) => res.ok)) throw new Error('database read failed');
  const aliases = await readAliases(env);
  const loose = await unlinked.json();
  const goesHere = loose.some((t) => {
    const its = reciterKey(t.reciter_name) || String(t.reciter_name ?? '').trim();
    return its === key || Number(aliases[its]) === id;
  });
  const empty = (await onPage.json()).length === 0 && (await byName.json()).length === 0 && !goesHere && loose.length < ROWS;
  const followers = (await follows.json()).length;
  const isProtected = id === UNKNOWN_PAGE || name === NOT_A_RECITER || key === reciterKey(NOT_A_RECITER);
  return { reciter: { id: reciter.id, name: reciter.name, image_url: reciter.image_url ?? null }, empty, followers, protected: isProtected };
}

async function emptyCheck(env, body) {
  const id = idOf(body.id);
  if (!id) return json({ error: 'invalid id' }, 400);
  const state = await pageState(env, id);
  if (!state) return json({ error: 'reciter not found' }, 404);
  const { reciter, empty, followers } = state;
  return json({ reciter: { id: reciter.id, name: reciter.name }, empty, followers, deletable: empty && !state.protected });
}

async function deleteEmpty(env, body) {
  const id = idOf(body.id);
  if (!id) return json({ error: 'invalid id' }, 400);
  const shown = Number(body.followers);
  if (!Number.isInteger(shown) || shown < 0) return json({ error: 'followers: the count shown' }, 400);
  const state = await pageState(env, id);
  if (!state) return json({ error: 'reciter not found' }, 404);
  if (state.protected) return json({ error: 'this page is the library\'s own' }, 400);
  if (!state.empty) return json({ error: 'the page has tracks' }, 409);
  if (state.followers > shown) return json({ error: 'followers changed', followers: state.followers }, 409);
  const { reciter } = state;

  // The page as it was (its name and photo only), kept in the bucket first
  await env.R2.put(`backups/reciters/deleted-${id}-${Date.now()}.json`, JSON.stringify({ deleted: reciter, at: new Date().toISOString() }), AS_JSON);

  if (state.followers) {
    const unfollowed = await db(env, `follows?followed_reciter_id=eq.${id}`, { method: 'DELETE', headers: { prefer: 'return=minimal' } });
    if (!unfollowed.ok) {
      console.error('delete-empty: follows', unfollowed.status, await unfollowed.text().catch(() => ''));
      return json({ error: 'follows delete failed' }, 502);
    }
  }
  const aliases = await readAliases(env);
  const left = aliasesWithout(aliases, id);
  if (Object.keys(left).length !== Object.keys(aliases).length) await env.R2.put(ALIASES_KEY, JSON.stringify(left), AS_JSON);

  const removed = await db(env, `reciters?id=eq.${id}`, { method: 'DELETE', headers: { prefer: 'return=minimal' } });
  if (!removed.ok) {
    // The database's own words stay in the server's log, never in the answer
    console.error('delete-empty: reciter', removed.status, await removed.text().catch(() => ''));
    return json({ error: 'reciter delete failed' }, 502);
  }

  // Its photo, once no one else's (a track's cover, another page's photo, an account's picture)
  const files = [];
  const key = bucketKeyOf(reciter.image_url);
  if (key && !NOT_A_TRACKS_FILE.test(key) && !(await usedElsewhere(env, key, reciter.image_url))) {
    await env.R2.delete([key, ...thumbKeys(key)]);
    files.push(key);
  }
  // Its photo with the background taken away (functions/api/admin/library.js, "cutout")
  const index = await env.R2.get(CUTOUTS).then((o) => (o ? o.json() : null)).catch(() => null);
  if (index && index[id]) {
    const url = String(index[id].url || '');
    delete index[id];
    await env.R2.put(CUTOUTS, JSON.stringify(index), { httpMetadata: { contentType: 'application/json', cacheControl: 'public, max-age=300' } });
    if (url.startsWith(`${OWN}cutouts/`)) {
      await env.R2.delete(url.slice(OWN.length));
      files.push(url.slice(OWN.length));
    }
  }
  return json({ deleted: id, name: reciter.name, followers: state.followers, files });
}

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.R2) return json({ error: 'server not configured' }, 500);

  const caller = await getCaller(request);
  if (!caller) return json({ error: 'not signed in' }, 401);
  if (!caller.isAdmin) return json({ error: 'forbidden' }, 403);

  const body = await request.json().catch(() => ({}));
  try {
    if (body.action === 'photo') return await photo(env, body);
    if (body.action === 'merge') {
      const res = await merge(env, body);
      await dropCards(request);
      return res;
    }
    if (body.action === 'empty-check') return await emptyCheck(env, body);
    if (body.action === 'delete-empty') {
      const res = await deleteEmpty(env, body);
      if (res.ok) await dropCards(request);
      return res;
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    return json({ error: String(e?.message ?? e) }, 502);
  }
}
