// The library's files on soutalahzan.com, read by the apps instead of the
// database's pages (cloudflare/library_snapshot.js, functions/api/library-snapshot.js,
// scripts/library-snapshot.mjs, .github/workflows/library-snapshot.yml, and the
// mark db() leaves in cloudflare/server-api.js).
// node --test scripts/site/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TRACK_COLUMNS, MIN_TRACKS, REFRESH_MS, NEW_BEFORE_REBUILD, POINTER_KEY, CHANGED_KEY, PREFIX, IMMUTABLE, POINTER_CACHE,
  checkTracks, checkReciters, contentHash, decide, keepsFiles, checkPointer, changesLibrary, sha256Hex, fileName, fileUrl,
  oldFiles, KEEP_VERSIONS,
} from '../../cloudflare/library_snapshot.js';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
console.error = () => {};
console.log = () => {};

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-19T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

// A public track as the database holds it (with the columns never written)
const dbRow = (id, extra = {}) => ({
  id, title: `قصيدة ${id}`, file_name: `${id}.mp3`, reciter_name: 'باسم الكربلائي', reciter_id: 2,
  image_url: `https://soutalahzan.com/c/${id}.jpg`, file_url: `https://soutalahzan.com/a/${id}.mp3`, category: 'لطميات',
  duration: '05:10', listen_count: id % 97, user_id: 'u1', album: null,
  lyrics: 'يا حسين', synced_lyrics: '[00:01] يا حسين', lyrics_status: 'done', status: 'public', created_at: '2026-01-01', ...extra,
});
const written = (row) => Object.fromEntries(TRACK_COLUMNS.filter((c) => c in row).map((c) => [c, row[c]]));
const library = (n, top = n) => Array.from({ length: n }, (_, i) => written(dbRow(top - i)));
const RECITERS = [{ id: 2, name: 'باسم الكربلائي', image_url: null }, { id: 3, name: 'سيد فاقد الموسوي', image_url: 'https://soutalahzan.com/r/3.jpg' }];

// ---------- What may go in, and when it is refused ----------

test('aWholeLibraryWithTheAllowedColumnsPasses', () => {
  assert.equal(checkTracks(library(1200), { expected: 1200 }), null);
  assert.equal(checkReciters(RECITERS), null);
});

test('theWordsOfAPoemAndAnyOtherColumnAreNeverWritten', () => {
  for (const column of ['lyrics', 'synced_lyrics', 'lyrics_status', 'status', 'created_at', 'likes_count']) {
    const rows = library(1200);
    rows[5][column] = 'x';
    assert.match(checkTracks(rows, { expected: 1200 }), new RegExp(`column ${column}`), column);
  }
  assert.match(checkReciters([{ ...RECITERS[0], bio: 'x' }]), /column bio/);
});

test('aReadingThatMissedTracksIsRefused', () => {
  assert.match(checkTracks(library(1200), { expected: 1201 }), /read 1200, the database counts 1201/);
  assert.match(checkTracks(library(900), { expected: 900 }), /only 900/);
  assert.ok(MIN_TRACKS >= 1000);
});

test('farFewerTracksThanBeforeAreRefusedUnlessForced', () => {
  const rows = library(8000);
  assert.match(checkTracks(rows, { expected: 8000, previousCount: 10000 }), /8000 against 10000/);
  assert.equal(checkTracks(rows, { expected: 8000, previousCount: 10000, force: true }), null);
  assert.equal(checkTracks(library(9500), { expected: 9500, previousCount: 10000 }), null);
  assert.match(checkReciters([RECITERS[0]], { previousCount: 72 }), /1 against 72/);
});

test('eachTrackHasItsOwnIdNewestFirstAndAFileToPlay', () => {
  const twice = library(1200);
  twice[7].id = twice[6].id;
  assert.match(checkTracks(twice, { expected: 1200 }), /out of order or twice/);
  const noId = library(1200);
  delete noId[3].id;
  assert.match(checkTracks(noId, { expected: 1200 }), /no id/);
  const silent = library(1200).map((r, i) => (i < 20 ? { ...r, file_url: null } : r));
  assert.match(checkTracks(silent, { expected: 1200 }), /have a file to play/);
});

test('listenCountsAloneDoNotMakeNewFiles', async () => {
  const rows = library(1200);
  const same = await contentHash(rows, RECITERS);
  assert.equal(await contentHash(rows.map((r) => ({ ...r, listen_count: r.listen_count + 50 })), RECITERS), same);
  assert.notEqual(await contentHash(rows.map((r, i) => (i ? r : { ...r, title: 'عنوان جديد' })), RECITERS), same);
  assert.notEqual(await contentHash(rows, [RECITERS[0]]), same);
});

// ---------- When the library is read again ----------

const pointerAt = (filesAt, checkedAt = filesAt, count = 15000) => ({
  version: 1, generated_at: iso(filesAt), checked_at: iso(checkedAt), content_hash: 'a'.repeat(64),
  tracks: { url: fileUrl(fileName('tracks', 'b'.repeat(64))), sha256: 'b'.repeat(64), count, max_id: 29000, bytes: 9_000_000 },
  reciters: { url: fileUrl(fileName('reciters', 'c'.repeat(64))), sha256: 'c'.repeat(64), count: 72, bytes: 9000 },
});

test('theLibraryIsReadAgainOnlyWhenNeeded', () => {
  const fresh = pointerAt(NOW - HOUR);
  const upToDate = { kept: 15000, added: 0 };
  assert.deepEqual(decide({ pointer: fresh, probe: upToDate, now: NOW }), { rebuild: false, reason: 'up to date' });
  assert.equal(decide({ pointer: fresh, probe: { kept: 15000, added: 3 }, now: NOW }).rebuild, false); // the apps ask for those
  assert.equal(decide({ pointer: null, now: NOW }).rebuild, true);
  assert.equal(decide({ pointer: fresh, probe: upToDate, now: NOW, force: true }).rebuild, true);
  assert.equal(decide({ pointer: pointerAt(NOW - REFRESH_MS), probe: upToDate, now: NOW }).reason, 'due');
  assert.match(decide({ pointer: fresh, probe: { kept: 14999, added: 0 }, now: NOW }).reason, /removed or hidden/);
  assert.match(decide({ pointer: fresh, probe: { kept: 15000, added: NEW_BEFORE_REBUILD }, now: NOW }).reason, /added/);
  assert.equal(decide({ pointer: fresh, probe: null, now: NOW }).rebuild, true);
});

test('aChangeOnTheSiteSinceTheLastFullReadingIsReadAgain', () => {
  const p = pointerAt(NOW - 2 * HOUR, NOW - HOUR);
  const probe = { kept: 15000, added: 0 };
  assert.equal(decide({ pointer: p, probe, changedAt: iso(NOW - 30 * 60 * 1000), now: NOW }).reason, 'changed on the site');
  assert.equal(decide({ pointer: p, probe, changedAt: iso(NOW - 90 * 60 * 1000), now: NOW }).rebuild, false);
});

test('theSameFilesAreKeptWhenOnlyListenCountsChangedAndAreNotDue', () => {
  const p = pointerAt(NOW - HOUR);
  assert.equal(keepsFiles(p, p.content_hash, NOW), true);
  assert.equal(keepsFiles(p, 'd'.repeat(64), NOW), false);
  assert.equal(keepsFiles(pointerAt(NOW - REFRESH_MS), p.content_hash, NOW), false);
  assert.equal(keepsFiles(null, p.content_hash, NOW), false);
});

test('aPointerNamesOnlyFilesOnSoutalahzanThatCarryTheirSha', () => {
  const p = pointerAt(NOW - HOUR);
  assert.equal(checkPointer(p, null, { now: NOW }), null);
  assert.match(checkPointer({ ...p, tracks: { ...p.tracks, url: 'https://evil.example/library/v1/' + fileName('tracks', p.tracks.sha256) } }, null, { now: NOW }), /tracks.url/);
  assert.match(checkPointer({ ...p, tracks: { ...p.tracks, sha256: 'e'.repeat(64) } }, null, { now: NOW }), /tracks.url/);
  assert.match(checkPointer({ ...p, checked_at: iso(NOW + HOUR) }, null, { now: NOW }), /future/);
  assert.match(checkPointer(pointerAt(NOW, NOW, 12000), pointerAt(NOW - HOUR), { now: NOW }), /12000 tracks against 15000/);
  assert.equal(checkPointer(pointerAt(NOW, NOW, 12000), pointerAt(NOW - HOUR), { now: NOW, force: true }), null);
  assert.match(checkPointer({ ...p, version: 2 }, null, { now: NOW }), /version/);
});

// ---------- The mark the site's own changes leave ----------

test('onlyChangesToWhatTheFilesHoldLeaveAMark', () => {
  const patch = (body) => ({ method: 'PATCH', body: JSON.stringify(body) });
  assert.equal(changesLibrary('audio_library?id=eq.5', patch({ title: 'x' })), true);
  assert.equal(changesLibrary('audio_library?id=in.(1,2)', patch({ category: 'x' })), true);
  assert.equal(changesLibrary('audio_library?id=eq.5', patch({ lyrics: 'x', lyrics_status: 'done' })), false);
  assert.equal(changesLibrary('audio_library?id=eq.5', patch({ synced_lyrics: 'x', lyrics_sync_source: 'gemini' })), false);
  assert.equal(changesLibrary('audio_library?select=id,title', { method: 'POST', body: '[]' }), true);
  assert.equal(changesLibrary('audio_library?id=eq.5', { method: 'DELETE' }), true);
  assert.equal(changesLibrary('audio_library?id=eq.5&select=user_id'), false);
  assert.equal(changesLibrary('reciters?id=eq.3', patch({ image_url: 'https://soutalahzan.com/r.jpg' })), true);
  assert.equal(changesLibrary('user_playlists?id=eq.3', patch({ tracks: [] })), false);
  assert.equal(changesLibrary('audio_library?id=eq.5', { method: 'PATCH', body: '{not json' }), true);
});

/** An R2 bucket: bodies, metadata, upload dates; put checks the SHA-256 it is given, as R2 does */
function bucket() {
  const objects = new Map();
  const meta = (key) => {
    const o = objects.get(key);
    return o && { key, size: o.body.length, uploaded: o.uploaded, httpMetadata: { ...o.httpMetadata }, customMetadata: { ...o.customMetadata } };
  };
  return {
    objects,
    puts: [],
    async put(key, value, opts = {}) {
      const body = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(await new Response(value).arrayBuffer());
      if (opts.sha256 && (await sha256Hex(body)) !== opts.sha256) throw new Error('The SHA-256 checksum you specified did not match');
      this.puts.push(key);
      objects.set(key, { body, uploaded: opts.uploaded || new Date(), httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
    },
    head: async (key) => meta(key) || null,
    async get(key) {
      const m = meta(key);
      return m ? { ...m, text: async () => new TextDecoder().decode(objects.get(key).body) } : null;
    },
    list: async ({ prefix = '' } = {}) => ({ objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).map(meta), truncated: false }),
    async delete(keys) { for (const k of [].concat(keys)) objects.delete(k); },
  };
}

test('theSitesChangesToTracksLeaveTheMarkAndTheWordsDoNot', async () => {
  const { db } = await import('../../cloudflare/server-api.js');
  const r2 = bucket();
  const env = { R2: r2, SUPABASE_SERVICE_ROLE_KEY: 's' };
  let status = 200;
  globalThis.fetch = async () => new Response('[]', { status });
  await db(env, 'audio_library?id=eq.5', { method: 'PATCH', body: JSON.stringify({ lyrics: 'x' }) });
  await db(env, 'audio_library?id=eq.5&select=user_id');
  assert.equal(r2.objects.has(CHANGED_KEY), false);
  status = 500;
  await db(env, 'audio_library?id=eq.5', { method: 'PATCH', body: JSON.stringify({ title: 'x' }) });
  assert.equal(r2.objects.has(CHANGED_KEY), false); // a change that failed changed nothing
  status = 200;
  const res = await db(env, 'audio_library?id=eq.5', { method: 'PATCH', body: JSON.stringify({ title: 'x' }) });
  assert.equal(res.status, 200);
  const mark = JSON.parse(await (await r2.get(CHANGED_KEY)).text());
  assert.ok(Date.now() - Date.parse(mark.at) < 60_000);
  // The bucket failing never fails the change
  const broken = { ...env, R2: { put: async () => { throw new Error('down'); } } };
  assert.equal((await db(broken, 'audio_library?id=eq.5', { method: 'DELETE' })).status, 200);
});

test('ofEachFileOnlyTheNewestThreeStayThePointersOnesAlwaysAmongThem', () => {
  const sha = (n) => String(n).padStart(2, '0').repeat(32);
  const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR);
  const key = (kind, n) => PREFIX + fileName(kind, sha(n));
  const objects = [
    ...[[1, 30], [2, 24], [3, 12], [4, 6], [5, 3], [6, 1]].map(([n, h]) => ({ key: key('tracks', n), uploaded: at(h) })),
    { key: key('reciters', 7), uploaded: at(30) }, { key: key('reciters', 8), uploaded: at(1) },
    { key: POINTER_KEY, uploaded: at(50) }, { key: CHANGED_KEY, uploaded: at(50) },
    { key: `${PREFIX}notes.txt`, uploaded: at(50) }, { key: 'cutouts/index.json', uploaded: at(50) },
  ];
  // The pointers name older files (2 now, 4 before; 5 and 6 written by runs whose pointer never moved): kept, with the newest
  const now = { tracks: { sha256: sha(2) }, reciters: { sha256: sha(7) } };
  const before = { tracks: { sha256: sha(4) }, reciters: { sha256: sha(7) } };
  assert.deepEqual(oldFiles(objects, [now, before]).sort(), [key('tracks', 1), key('tracks', 3), key('tracks', 5)].sort());
  // No pointer yet: the newest three
  assert.deepEqual(oldFiles(objects, [null, null]).sort(), [key('tracks', 1), key('tracks', 2), key('tracks', 3)].sort());
  // Two kept: the current and the previous
  assert.deepEqual(oldFiles(objects, [now, before], 2).sort(), [1, 3, 5, 6].map((n) => key('tracks', n)).sort());
  // Never anything but the files
  assert.equal(oldFiles(objects, [now, before], 1).some((k) => !/\/(tracks|reciters)-[0-9a-f]{16}\.json$/.test(k)), false);
});

// ---------- The endpoint: only the workflow, files checked, the pointer moved last ----------

const ISSUER = 'https://token.actions.githubusercontent.com';
const github = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwks = { keys: [{ ...(await crypto.subtle.exportKey('jwk', github.publicKey)), kid: 'gh1', alg: 'RS256', use: 'sig' }] };
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function tokenFor(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: ISSUER, aud: 'soutalahzan-library-snapshot', repository: 'zafirai121/sout_al_ahzan_web', ref: 'refs/heads/main',
    workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/library-snapshot.yml@refs/heads/main',
    iat: now, nbf: now, exp: now + 300, ...claims,
  };
  const head = b64url(JSON.stringify({ alg: 'RS256', kid: 'gh1', typ: 'JWT' }));
  const payload = b64url(JSON.stringify(body));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', github.privateKey, new TextEncoder().encode(`${head}.${payload}`));
  return `${head}.${payload}.${b64url(new Uint8Array(signature))}`;
}

const endpoint = await import('../../functions/api/library-snapshot.js');
const HANDLERS = { GET: endpoint.onRequestGet, PUT: endpoint.onRequestPut, POST: endpoint.onRequestPost };

/** A request to the endpoint as Cloudflare hands it over (a body's length in its header) */
async function ask(env, method, { query = '', body, headers = {}, token } = {}) {
  const bytes = body === undefined ? undefined : typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
  const request = new Request(`https://web.soutalahzan.com/api/library-snapshot${query}`, {
    method,
    headers: { ...(token !== null && { authorization: `Bearer ${token ?? (await tokenFor())}` }), ...(bytes && { 'content-length': String(bytes.length) }), ...headers },
    body: bytes,
  });
  const res = await HANDLERS[method]({ request, env });
  return { status: res.status, body: await res.json() };
}

function siteWorld() {
  const r2 = bucket();
  globalThis.fetch = async (url) => {
    if (String(url) === `${ISSUER}/.well-known/jwks`) return Response.json(jwks);
    throw new Error(`unexpected ${url}`);
  };
  return { r2, env: { R2: r2 } };
}

async function filesFor(rows, reciters = RECITERS) {
  const out = {};
  for (const [kind, list] of [['tracks', rows], ['reciters', reciters]]) {
    const body = Buffer.from(JSON.stringify(list));
    const sha = await sha256Hex(body);
    out[kind] = { name: fileName(kind, sha), body, sha };
  }
  const pointer = {
    version: 1, generated_at: iso(Date.now() - 1000), checked_at: iso(Date.now() - 1000), content_hash: await contentHash(rows, reciters),
    tracks: { url: fileUrl(out.tracks.name), sha256: out.tracks.sha, count: rows.length, max_id: rows[0].id, bytes: out.tracks.body.length },
    reciters: { url: fileUrl(out.reciters.name), sha256: out.reciters.sha, count: reciters.length, bytes: out.reciters.body.length },
  };
  return { ...out, pointer };
}

const upload = (env, f, extra = {}) => ask(env, 'PUT', { query: `?name=${f.name}`, body: f.body, headers: { 'x-content-sha256': f.sha }, ...extra });

test('onlyThisRepositorysWorkflowMayAsk', async () => {
  const { env } = siteWorld();
  assert.equal((await ask(env, 'GET', { token: null })).status, 403);
  assert.equal((await ask(env, 'GET', { token: await tokenFor({ workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/library.yml@refs/heads/main' }) })).status, 403);
  assert.equal((await ask(env, 'GET', { token: await tokenFor({ ref: 'refs/heads/feat/x' }) })).status, 403);
  assert.equal((await ask(env, 'POST', { token: await tokenFor({ aud: 'soutalahzan-storage' }), body: '{}' })).status, 403);
  assert.deepEqual((await ask(env, 'GET')).body, { pointer: null, changed_at: null });
});

test('aFileIsWrittenOnceUnderItsShaAndNeverReplaced', async () => {
  const { r2, env } = siteWorld();
  const f = (await filesFor(library(1200))).tracks;
  const first = await upload(env, f);
  assert.deepEqual(first.body, { stored: true, size: f.body.length });
  const kept = await r2.head(PREFIX + f.name);
  assert.equal(kept.httpMetadata.cacheControl, IMMUTABLE);
  assert.match(kept.httpMetadata.contentType, /^application\/json/);
  assert.equal(kept.customMetadata.sha256, f.sha);
  assert.deepEqual((await upload(env, f)).body, { stored: false, exists: true, size: f.body.length });
  // A body that isn't what its SHA-256 says: refused by R2, nothing written
  const other = Buffer.from(JSON.stringify(library(1201)));
  assert.equal((await upload(env, { ...f, name: fileName('tracks', 'f'.repeat(64)), sha: 'f'.repeat(64), body: other })).status, 422);
  assert.equal(r2.objects.has(PREFIX + fileName('tracks', 'f'.repeat(64))), false);
  // Names other than the files', or a SHA-256 its name doesn't carry
  assert.equal((await upload(env, { ...f, name: 'latest.json' })).status, 400);
  assert.equal((await upload(env, { ...f, name: '../backups/x.json' })).status, 400);
  assert.equal((await upload(env, { ...f, sha: 'f'.repeat(64) })).status, 400);
  assert.equal((await upload(env, { ...f, body: Buffer.from('{"other":1}') })).status, 409);
});

test('thePointerMovesOnlyToFilesWrittenAndChecked', async () => {
  const { r2, env } = siteWorld();
  const files = await filesFor(library(1200));
  const post = (pointer, force) => ask(env, 'POST', { body: JSON.stringify({ pointer, force }), headers: { 'content-type': 'application/json' } });
  assert.match((await post(files.pointer)).body.error, /tracks: file not written/);
  await upload(env, files.tracks);
  assert.match((await post(files.pointer)).body.error, /reciters: file not written/);
  await upload(env, files.reciters);
  assert.match((await post({ ...files.pointer, tracks: { ...files.pointer.tracks, bytes: 99 } })).body.error, /tracks: file differs/);
  assert.equal(r2.objects.has(POINTER_KEY), false);

  const moved = await post({ ...files.pointer, extra: 'dropped' });
  assert.deepEqual(moved.body, { ok: true, tracks: 1200, reciters: 2, removed: 0 });
  const kept = await r2.get(POINTER_KEY);
  assert.equal(kept.httpMetadata.cacheControl, POINTER_CACHE);
  const pointer = JSON.parse(await kept.text());
  assert.deepEqual(Object.keys(pointer).sort(), ['checked_at', 'content_hash', 'generated_at', 'reciters', 'tracks', 'version']);
  assert.equal(pointer.tracks.url, `https://soutalahzan.com/library/v1/${files.tracks.name}`);

  // Far fewer tracks than the pointer before: refused unless forced
  const fewer = await filesFor(library(1000));
  await upload(env, fewer.tracks);
  assert.match((await post(fewer.pointer)).body.error, /1000 tracks against 1200/);
  assert.equal(JSON.parse(await (await r2.get(POINTER_KEY)).text()).tracks.count, 1200);
  assert.equal((await post(fewer.pointer, true)).body.ok, true);
});

test('eachTimeThePointerMovesOnlyTheNewestThreeOfEachFileStay', async () => {
  const { r2, env } = siteWorld();
  await r2.put(CHANGED_KEY, '{}');
  const post = (pointer) => ask(env, 'POST', { body: JSON.stringify({ pointer }), headers: { 'content-type': 'application/json' } });
  const kept = (kind) => [...r2.objects.keys()].filter((k) => k.startsWith(`${PREFIX}${kind}-`));
  const versions = [];
  for (let i = 0; i < 6; i++) {
    const v = await filesFor(library(1100 + i * 10));
    for (const f of [v.tracks, v.reciters]) await upload(env, f);
    r2.objects.get(PREFIX + v.tracks.name).uploaded = new Date(Date.now() - (10 - i) * HOUR);
    const answer = (await post(v.pointer)).body;
    assert.equal(answer.ok, true);
    assert.equal(answer.removed, i >= KEEP_VERSIONS ? 1 : 0, `version ${i + 1}`);
    assert.equal(kept('tracks').length, Math.min(i + 1, KEEP_VERSIONS), `version ${i + 1}`);
    assert.ok(r2.objects.has(PREFIX + v.tracks.name), 'the current file stays');
    if (i > 0) assert.ok(r2.objects.has(PREFIX + versions[i - 1].tracks.name), 'the previous one stays (an app may have just read it)');
    versions.push(v);
  }
  for (const v of versions.slice(0, 3)) assert.equal(r2.objects.has(PREFIX + v.tracks.name), false);
  // The reciters, never changed: one file all along; the pointer and the mark untouched
  assert.equal(kept('reciters').length, 1);
  assert.ok(r2.objects.has(POINTER_KEY) && r2.objects.has(CHANGED_KEY));
  // Only the listen counts checked again (same files): nothing more removed
  assert.equal((await post({ ...versions[5].pointer, checked_at: iso(Date.now()) })).body.removed, 0);
  assert.equal(kept('tracks').length, KEEP_VERSIONS);
});

// ---------- The script, end to end against the endpoint and a database ----------

/** A database answering PostgREST's way, through the script's get() */
function database(rows, reciters = RECITERS) {
  const state = { rows, reciters, reads: 0 };
  const filter = (list, query) => {
    let out = list;
    const lt = /id=lt\.(\d+)/.exec(query);
    const lte = /id=lte\.(\d+)/.exec(query);
    const gt = /id=gt\.(\d+)/.exec(query);
    if (lt) out = out.filter((r) => r.id < Number(lt[1]));
    if (lte) out = out.filter((r) => r.id <= Number(lte[1]));
    if (gt) out = out.filter((r) => r.id > Number(gt[1]));
    return out;
  };
  state.get = async (path, { count = false } = {}) => {
    state.reads++;
    const [table, query] = path.split('?');
    const limit = Number(/limit=(\d+)/.exec(query)?.[1] || 1000);
    if (table === 'reciters') return { rows: filter(state.reciters, query).slice(0, limit), total: null };
    const matching = filter(state.rows, query).sort((a, b) => b.id - a.id);
    return { rows: matching.slice(0, limit), total: count ? matching.length : null };
  };
  return state;
}

const { run, readTracks, readChecked, Refused } = await import('../library-snapshot.mjs');

test('theScriptReadsEveryTrackFromItsLastIdAndOnlyTheAllowedColumns', async () => {
  const db = database(Array.from({ length: 2345 }, (_, i) => dbRow(3000 - i)));
  const { rows, expected } = await readTracks(db.get);
  assert.equal(rows.length, 2345);
  assert.equal(expected, 2345);
  assert.equal(rows[0].id, 3000);
  assert.deepEqual(Object.keys(rows[0]), TRACK_COLUMNS);
  assert.ok(rows.every((r) => !('lyrics' in r) && !('synced_lyrics' in r)));
});

test('aTrackRemovedWhileReadingIsReadAgainAndAPersistentGapRefused', async () => {
  const db = database(Array.from({ length: 1500 }, (_, i) => dbRow(2000 - i)));
  const get = db.get;
  let tricks = 1;
  // The first count sees one more track than the pages did (removed meanwhile)
  db.get = async (path, opts) => {
    const answer = await get(path, opts);
    if (opts?.count && tricks-- > 0) return { ...answer, total: answer.total + 1 };
    return answer;
  };
  const { tracks } = await readChecked(db.get, null, false, 0);
  assert.equal(tracks.length, 1500);
  db.get = async (path, opts) => {
    const answer = await get(path, opts);
    return opts?.count ? { ...answer, total: answer.total + 1 } : answer;
  };
  await assert.rejects(readChecked(db.get, null, false, 0), Refused);
});

test('aDryRunWritesTheFilesLocallyAndSendsNothing', async () => {
  const db = database(Array.from({ length: 1300 }, (_, i) => dbRow(5000 - i)));
  globalThis.fetch = async (url) => { throw new Error(`nothing is sent: ${url}`); };
  const dir = mkdtempSync(join(tmpdir(), 'snapshot-'));
  const { pointer } = await run({ dryRun: dir, get: db.get, now: () => NOW });
  assert.equal(checkPointer(pointer, null, { now: NOW }), null);
  const names = readdirSync(dir).sort();
  assert.deepEqual(names, ['latest.json', fileName('reciters', pointer.reciters.sha256), fileName('tracks', pointer.tracks.sha256)].sort());
  const body = readFileSync(join(dir, fileName('tracks', pointer.tracks.sha256)));
  assert.equal(await sha256Hex(body), pointer.tracks.sha256);
  const rows = JSON.parse(body);
  assert.equal(rows.length, 1300);
  assert.equal(JSON.stringify(rows).includes('يا حسين'), false); // never the words
});

test('theWorkflowsRunsMakeTheFilesThenKeepThemUntilNeeded', async () => {
  const { r2, env } = siteWorld();
  const db = database(Array.from({ length: 1300 }, (_, i) => dbRow(5000 - i)));
  process.env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://github.test/token?x=1';
  process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'runner';
  let clock = Date.now() - HOUR; // the runs below span forty minutes, never ahead of the endpoint's own clock
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === `${ISSUER}/.well-known/jwks`) return Response.json(jwks);
    if (u.startsWith('https://github.test/token')) return Response.json({ value: await tokenFor() });
    if (u.startsWith('https://web.soutalahzan.com/api/library-snapshot')) {
      const body = init.body === undefined ? undefined : Buffer.from(init.body);
      const request = new Request(u, { method: init.method, headers: { ...init.headers, ...(body && { 'content-length': String(body.length) }) }, body });
      return HANDLERS[init.method]({ request, env });
    }
    throw new Error(`unexpected ${u}`);
  };
  const now = () => clock;

  // The first run: the files and the pointer
  const first = await run({ get: db.get, now });
  assert.equal(first.rebuilt, true);
  const pointer = JSON.parse(await (await r2.get(POINTER_KEY)).text());
  assert.equal(pointer.tracks.count, 1300);
  const stored = r2.objects.get(PREFIX + fileName('tracks', pointer.tracks.sha256));
  assert.equal(await sha256Hex(stored.body), pointer.tracks.sha256);

  // Ten minutes on, nothing changed: two counts, nothing read or written
  clock += 10 * 60 * 1000;
  const puts = r2.puts.length;
  const reads = db.reads;
  assert.deepEqual(await run({ get: db.get, now }), { rebuilt: false, reason: 'up to date' });
  assert.equal(db.reads - reads, 2);
  assert.equal(r2.puts.length, puts);

  // A few tracks added: the apps ask for those; still the same files
  db.rows.unshift(dbRow(5001), dbRow(5002));
  db.rows.sort((a, b) => b.id - a.id);
  assert.equal((await run({ get: db.get, now })).rebuilt, false);

  // Only listen counts changed, then the site changed a title's mark: read again, the same files kept
  db.rows = db.rows.filter((r) => r.id <= 5000).map((r) => ({ ...r, listen_count: r.listen_count + 1 }));
  await r2.put(CHANGED_KEY, JSON.stringify({ at: new Date(clock).toISOString() }));
  clock += 60 * 1000;
  assert.deepEqual(await run({ get: db.get, now }), { rebuilt: false, reason: 'checked' });
  const checked = JSON.parse(await (await r2.get(POINTER_KEY)).text());
  assert.equal(checked.tracks.sha256, pointer.tracks.sha256);
  assert.ok(Date.parse(checked.checked_at) > Date.parse(pointer.checked_at));

  // A track removed: new files
  db.rows = db.rows.filter((r) => r.id !== 4990);
  clock += 10 * 60 * 1000;
  assert.equal((await run({ get: db.get, now })).rebuilt, true);
  const after = JSON.parse(await (await r2.get(POINTER_KEY)).text());
  assert.equal(after.tracks.count, 1299);
  assert.notEqual(after.tracks.sha256, pointer.tracks.sha256);

  // A reading that lost most of the library: refused, the files before stay
  db.rows = db.rows.slice(0, 1000);
  clock += 10 * 60 * 1000;
  await assert.rejects(run({ get: db.get, now }), /1000 against 1299/);
  assert.equal(JSON.parse(await (await r2.get(POINTER_KEY)).text()).tracks.count, 1299);
});

// ---------- The workflow ----------

test('theWorkflowRunsEveryTenMinutesWithGitHubsTokenAndNoSecret', () => {
  const yml = read('.github/workflows/library-snapshot.yml');
  assert.match(yml, /cron: '\*\/10 \* \* \* \*'/);
  assert.match(yml, /id-token: write/);
  assert.match(yml, /contents: read/);
  assert.doesNotMatch(yml, /secrets\./);
  assert.match(yml, /node scripts\/library-snapshot\.mjs/);
  assert.match(yml, /FORCE: \$\{\{ inputs\.force/);
});
