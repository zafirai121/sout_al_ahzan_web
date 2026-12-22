// /api/admin/audio: only the "AAC 96" workflow of this repository (by its
// numbers), on main, started by hand, on GitHub's machines; the copy streamed
// into the bucket (never read whole), never over a file it did not make, kept
// only with its index first; a track moved to its copy only once the copy is
// checked again, only if it still has that MP3, and back again exactly.
// node --test scripts/site/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPABASE_URL } from '../../cloudflare/seo.js';
import { fakeBucket, fakeDatabase, fakeGithub, JWKS_URL } from './fakes.mjs';
import { onRequestPost, onRequestPut, WORKFLOW } from '../../functions/api/admin/audio.js';

const OWN = 'https://soutalahzan.com/';
const github = fakeGithub();
let database;
let bucket;
let beforePatch = null;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u === JWKS_URL) return Response.json(github.jwks);
  if (beforePatch && init?.method === 'PATCH') beforePatch();
  const answer = database && (await database.handle(u, init));
  if (answer) return answer;
  throw new Error(`unexpected fetch ${u}`);
};
const logged = [];
console.error = (...a) => logged.push(a.join(' '));

const fresh = (tracks = []) => {
  bucket = fakeBucket();
  database = fakeDatabase(SUPABASE_URL, { audio_library: tracks });
  beforePatch = null;
  return { R2: bucket, SUPABASE_SERVICE_ROLE_KEY: 'service' };
};

const now = () => Math.floor(Date.now() / 1000);
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'soutalahzan-aac96',
  repository: 'zafirai121/sout_al_ahzan_web',
  repository_id: '1289087434',
  repository_owner: 'zafirai121',
  repository_owner_id: '208250152',
  ref: 'refs/heads/main',
  workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/aac96.yml@refs/heads/main',
  event_name: 'workflow_dispatch',
  runner_environment: 'github-hosted',
};
const token = (over = {}) => github.sign({ ...CLAIMS, exp: now() + 300, nbf: now() - 5, ...over });
const post = (body, auth = token()) => new Request('https://web.soutalahzan.com/api/admin/audio', {
  method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

// An MP4 as the bucket would see its start: ftyp, then moov (or mdat first), then the audio
const box = (type, size) => { const b = new Uint8Array(size); new DataView(b.buffer).setUint32(0, size); b.set(new TextEncoder().encode(type), 4); return b; };
const mp4 = (order = ['ftyp', 'moov', 'mdat'], audio = 4000) => {
  const sizes = { ftyp: 28, moov: 600, mdat: audio };
  const parts = order.map((t) => box(t, sizes[t]));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A PUT as the workflow sends it; its body may be read only as a stream. */
function put(key, bytes, { headers = {}, auth = token() } = {}) {
  const req = new Request(`https://web.soutalahzan.com/api/admin/audio?key=${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${auth}`,
      'content-type': 'audio/mp4',
      'content-length': String(bytes.length),
      'x-sha256': sha(bytes),
      'x-seconds': '312.45',
      ...headers,
    },
    body: bytes,
    duplex: 'half',
  });
  for (const whole of ['arrayBuffer', 'blob', 'text', 'json', 'formData', 'bytes']) {
    Object.defineProperty(req, whole, { value: () => { throw new Error(`the body was read whole (${whole})`); } });
  }
  return req;
}

const MP3 = 'باسم الكربلائي/يا حسين.mp3';
const COPY = 'باسم الكربلائي/يا حسين.m4a';
const encoded = (key) => OWN + key.split('/').map(encodeURIComponent).join('/');

// ─── Who may call ────────────────────────────────────────────────────────────

test('theWorkflowIsCheckedByEveryClaim', async () => {
  assert.equal(WORKFLOW.repositoryId, '1289087434');
  const env = fresh([{ id: 1, file_url: encoded(MP3) }]);
  const state = (auth) => onRequestPost({ env, request: post({ action: 'state', ids: [1] }, auth) });
  assert.equal((await state(token())).status, 200);
  for (const [why, over] of [
    ['another repository under the same name', { repository_id: '999' }],
    ['another owner under the same name', { repository_owner_id: '999' }],
    ['another workflow', { workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/library.yml@refs/heads/main' }],
    ['another branch', { ref: 'refs/heads/feature', workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/aac96.yml@refs/heads/feature' }],
    ['a pull request', { event_name: 'pull_request' }],
    ['a push', { event_name: 'push' }],
    ['a machine someone added', { runner_environment: 'self-hosted' }],
    ['the library workflow\'s audience', { aud: 'soutalahzan-library' }],
    ['expired', { exp: now() - 10 }],
    ['another repository', { repository: 'someone/sout_al_ahzan_web', workflow_ref: 'someone/sout_al_ahzan_web/.github/workflows/aac96.yml@refs/heads/main' }],
  ]) {
    const res = await state(token(over));
    assert.equal(res.status, 403, why);
    assert.deepEqual(await res.json(), { error: 'forbidden' });
  }
  assert.equal((await state('not-a-token')).status, 403);
  // Signed by another key
  const stranger = fakeGithub();
  assert.equal((await state(stranger.sign({ ...CLAIMS, exp: now() + 300 }, { alg: 'RS256', kid: 'test-key' }))).status, 403);
  const putRes = await onRequestPut({ env, request: put(MP3, mp4(), { auth: token({ event_name: 'push' }) }) });
  assert.equal(putRes.status, 403);
  assert.equal(bucket.puts.length, 0);
});

// ─── Upload ──────────────────────────────────────────────────────────────────

test('theCopyIsStreamedIntoTheBucketBesideItsMp3', async () => {
  const env = fresh();
  const mp3 = bucket.add(MP3, 'ID3 an mp3', { contentType: 'audio/mpeg' });
  const bytes = mp4();
  const res = await onRequestPut({ env, request: put(MP3, bytes, { headers: { 'x-source-etag': `"${mp3.etag}"` } }) });
  assert.equal(res.status, 201, await res.clone().text());
  const out = await res.json();
  assert.equal(out.key, COPY);
  assert.equal(out.size, bytes.length);
  assert.deepEqual(bucket.puts, [{ key: COPY, bodyIsStream: true, size: bytes.length }]);
  const head = await bucket.head(COPY);
  assert.equal(head.httpMetadata.contentType, 'audio/mp4');
  assert.equal(head.customMetadata.by, 'aac96');
  assert.equal(head.customMetadata.source, MP3);
  assert.equal(head.customMetadata.sourceEtag, mp3.etag);
  assert.equal(head.customMetadata.sha256, sha(bytes));
  assert.equal(head.customMetadata.seconds, '312.45');
  assert.ok(await bucket.head(MP3), 'the MP3 stays');
  // Sent again (a run that timed out after the upload): the same bytes are "already" there
  const again = await onRequestPut({ env, request: put(MP3, bytes, { headers: { 'x-source-etag': mp3.etag } }) });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).already, true);
  assert.equal(bucket.puts.length, 1);
});

test('nothingIsWrittenOverAFileItDidNotMake', async () => {
  const env = fresh();
  const mp3 = bucket.add(MP3, 'mp3');
  bucket.add(COPY, 'someone uploaded this', { contentType: 'audio/mp4' });
  const res = await onRequestPut({ env, request: put(MP3, mp4(), { headers: { 'x-source-etag': mp3.etag } }) });
  assert.equal(res.status, 409);
  assert.equal(new TextDecoder().decode(bucket.objects.get(COPY).bytes), 'someone uploaded this');
  // Ours, but other bytes (another conversion): left too
  bucket.objects.delete(COPY);
  bucket.add(COPY, mp4(), { contentType: 'audio/mp4', customMetadata: { by: 'aac96', source: MP3, sourceEtag: mp3.etag, sha256: 'f'.repeat(64) } });
  assert.equal((await onRequestPut({ env, request: put(MP3, mp4(), { headers: { 'x-source-etag': mp3.etag } }) })).status, 409);
  assert.equal(bucket.puts.length, 0);
});

test('aCopyOfAnMp3ThatChangedIsRefused', async () => {
  const env = fresh();
  bucket.add(MP3, 'mp3');
  const res = await onRequestPut({ env, request: put(MP3, mp4(), { headers: { 'x-source-etag': 'an-older-etag' } }) });
  assert.equal(res.status, 409);
  assert.equal(bucket.puts.length, 0);
  const none = await onRequestPut({ env, request: put('r/missing.mp3', mp4(), { headers: { 'x-source-etag': 'x' } }) });
  assert.equal(none.status, 404);
});

test('bytesThatAreNotWhatWasAnnouncedAreNotKept', async () => {
  const env = fresh();
  const mp3 = bucket.add(MP3, 'mp3');
  const res = await onRequestPut({ env, request: put(MP3, mp4(), { headers: { 'x-source-etag': mp3.etag, 'x-sha256': 'a'.repeat(64) } }) });
  assert.equal(res.status, 400);
  assert.equal(await bucket.head(COPY), null);
  const text = JSON.stringify(await res.json());
  assert.equal(text.includes('10037'), false, 'the bucket\'s own words stay in the log');
});

test('aCopyWithoutItsIndexFirstIsDeleted', async () => {
  const env = fresh();
  const mp3 = bucket.add(MP3, 'mp3');
  const res = await onRequestPut({ env, request: put(MP3, mp4(['ftyp', 'mdat', 'moov']), { headers: { 'x-source-etag': mp3.etag } }) });
  assert.equal(res.status, 422);
  assert.equal(await bucket.head(COPY), null);
});

test('onlyAnMp4OfTheRightSizeBesideALibraryMp3', async () => {
  const env = fresh();
  const mp3 = bucket.add(MP3, 'mp3');
  const etag = { 'x-source-etag': mp3.etag };
  const cases = [
    [put(MP3, mp4(), { headers: { ...etag, 'content-type': 'audio/mpeg' } }), 415],
    [put(MP3, mp4(), { headers: { ...etag, 'content-length': String(96 * 1024 * 1024) } }), 413],
    [put(MP3, mp4(), { headers: { ...etag, 'content-length': '100' } }), 413],
    [put(MP3, mp4(), { headers: { ...etag, 'x-sha256': 'nope' } }), 400],
    [put(MP3, mp4(), { headers: { 'x-source-etag': '' } }), 400],
    [put(MP3, mp4(), { headers: { ...etag, 'x-seconds': '-3' } }), 400],
    [put('r/a.m4a', mp4(), { headers: etag }), 400],
    [put('r/a.wav', mp4(), { headers: etag }), 400],
    [put('backups/a.mp3', mp4(), { headers: etag }), 400],
    [put('thumbs/a.mp3', mp4(), { headers: etag }), 400],
    [put('r/../a.mp3', mp4(), { headers: etag }), 400],
    [put('/r/a.mp3', mp4(), { headers: etag }), 400],
    [put('r//a.mp3', mp4(), { headers: etag }), 400],
  ];
  for (const [request, status] of cases) {
    const res = await onRequestPut({ env, request });
    assert.equal(res.status, status, `${request.url} ${await res.clone().text()}`);
  }
  assert.equal(bucket.puts.length, 0);
});

// ─── State ───────────────────────────────────────────────────────────────────

test('theStateOfEachTrackFromTheBucketItself', async () => {
  const env = fresh([
    { id: 1, file_url: encoded(MP3) },
    { id: 2, file_url: `${OWN}r/done.m4a` },
    { id: 3, file_url: 'https://example.com/x.mp3' },
  ]);
  const mp3 = bucket.add(MP3, 'mp3');
  bucket.add('r/done.mp3', 'old');
  const done = bucket.add('r/done.m4a', mp4(), { contentType: 'audio/mp4', customMetadata: { by: 'aac96', source: 'r/done.mp3', sourceEtag: 'e1', sha256: 'abc' } });
  const res = await onRequestPost({ env, request: post({ action: 'state', ids: [1, 2, 3] }) });
  const { tracks } = await res.json();
  const byId = Object.fromEntries(tracks.map((t) => [t.id, t]));
  assert.deepEqual(byId[1].mp3, { key: MP3, size: 3, etag: mp3.etag });
  assert.equal(byId[1].copy, null);
  assert.equal(byId[2].mp3.key, 'r/done.mp3');
  assert.deepEqual(byId[2].copy, { key: 'r/done.m4a', size: done.size, etag: done.etag, ours: true, sourceEtag: 'e1', sha256: 'abc' });
  assert.deepEqual([byId[3].mp3, byId[3].copy], [null, null]);
  assert.equal((await onRequestPost({ env, request: post({ action: 'state', ids: Array.from({ length: 101 }, (_, i) => i + 1) }) })).status, 400);
  assert.equal((await onRequestPost({ env, request: post({ action: 'state', ids: ['1'] }) })).status, 400);
});

// ─── Swap and back ───────────────────────────────────────────────────────────

function ready(url = encoded(MP3)) {
  const env = fresh([{ id: 1, title: 'يا حسين', file_url: url }]);
  const mp3 = bucket.add(MP3, 'mp3');
  bucket.add(COPY, mp4(), { contentType: 'audio/mp4', customMetadata: { by: 'aac96', source: MP3, sourceEtag: mp3.etag, sha256: 'abc' } });
  return env;
}

test('aTrackMovesToItsCheckedCopyAndBackExactly', async () => {
  const url = encoded(MP3);
  const env = ready(url);
  const res = await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
  assert.deepEqual(await res.json(), { swapped: [1], skipped: [] });
  assert.equal(database.tables.audio_library[0].file_url, url.replace(/\.mp3$/, '.m4a'));
  assert.ok(bucket.objects.has('library/v1/changed.json'), 'the apps\' library files are made again');
  assert.ok(await bucket.head(MP3), 'the MP3 stays for the way back');
  const twice = await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
  assert.deepEqual(await twice.json(), { swapped: [], skipped: [[1, 'already its copy']] });
  const back = await onRequestPost({ env, request: post({ action: 'unswap', ids: [1] }) });
  assert.deepEqual(await back.json(), { unswapped: [1], skipped: [] });
  assert.equal(database.tables.audio_library[0].file_url, url, 'the very address it had');
});

test('aPlainAddressStaysPlain', async () => {
  const env = ready(`${OWN}${MP3}`);
  await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
  assert.equal(database.tables.audio_library[0].file_url, `${OWN}${COPY}`);
  await onRequestPost({ env, request: post({ action: 'unswap', ids: [1] }) });
  assert.equal(database.tables.audio_library[0].file_url, `${OWN}${MP3}`);
});

test('noSwapUntilTheCopyIsFit', async () => {
  const cases = [
    ['no copy yet', () => bucket.objects.delete(COPY)],
    ['what is there is not our copy of it', () => { bucket.objects.get(COPY).customMetadata = {}; }],
    ['the MP3 changed since it was converted', () => { bucket.objects.get(COPY).customMetadata.sourceEtag = 'older'; }],
    ['the copy is not audio/mp4', () => { bucket.objects.get(COPY).httpMetadata.contentType = 'audio/mpeg'; }],
    ['the copy does not start with its index', () => { bucket.objects.get(COPY).bytes = mp4(['ftyp', 'mdat', 'moov']); }],
    ['its MP3 is not in the bucket', () => bucket.objects.delete(MP3)],
  ];
  for (const [why, spoil] of cases) {
    const env = ready();
    spoil();
    const res = await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
    assert.deepEqual(await res.json(), { swapped: [], skipped: [[1, why]] }, why);
    assert.equal(database.tables.audio_library[0].file_url, encoded(MP3));
  }
});

test('aChangeMadeMeanwhileWins', async () => {
  const env = ready();
  beforePatch = () => { database.tables.audio_library[0].file_url = `${OWN}r/replaced.mp3`; };
  const res = await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
  assert.deepEqual(await res.json(), { swapped: [], skipped: [[1, 'changed meanwhile']] });
  assert.equal(database.tables.audio_library[0].file_url, `${OWN}r/replaced.mp3`);
});

test('noWayBackWithoutTheMp3', async () => {
  const env = ready();
  await onRequestPost({ env, request: post({ action: 'swap', ids: [1] }) });
  bucket.objects.delete(MP3);
  const res = await onRequestPost({ env, request: post({ action: 'unswap', ids: [1] }) });
  assert.deepEqual(await res.json(), { unswapped: [], skipped: [[1, 'its MP3 is not in the bucket']] });
  assert.match(database.tables.audio_library[0].file_url, /\.m4a$/);
});

test('notOurCopyNoWayBack', async () => {
  const env = fresh([{ id: 1, file_url: `${OWN}r/up.m4a` }]);
  bucket.add('r/up.m4a', mp4(), { contentType: 'audio/mp4' });
  bucket.add('r/up.mp3', 'mp3');
  const res = await onRequestPost({ env, request: post({ action: 'unswap', ids: [1] }) });
  assert.deepEqual(await res.json(), { unswapped: [], skipped: [[1, 'not our copy']] });
});

test('twentyTracksAtMostAndShortAnswers', async () => {
  const env = ready();
  assert.equal((await onRequestPost({ env, request: post({ action: 'swap', ids: Array.from({ length: 21 }, (_, i) => i + 1) }) })).status, 400);
  assert.equal((await onRequestPost({ env, request: post({ action: 'nope' }) })).status, 400);
  const missing = await onRequestPost({ env, request: post({ action: 'swap', ids: [1, 99] }) });
  assert.deepEqual((await missing.json()).skipped, [[99, 'no such track']]);
  // A failure says only that: no stack, no database words
  database = { handle: async () => new Response('relation "audio_library" violates secret_constraint', { status: 500 }) };
  logged.length = 0;
  const res = await onRequestPost({ env, request: post({ action: 'state', ids: [1] }) });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'failed' });
  assert.ok(logged.length > 0, 'said in the server\'s log');
});
