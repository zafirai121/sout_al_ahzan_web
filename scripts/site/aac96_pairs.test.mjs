// An AAC copy and the MP3 it came from (X.m4a beside X.mp3) are one file:
// a track pointing to either keeps both, nothing imports the other as another
// track, and deleting the track's file deletes both, unless another track
// still uses the other (cloudflare/aac96.js, scripts/library.mjs,
// /api/admin/library, /api/admin/delete-track, cloudflare/copies.js).
// node --test scripts/site/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPABASE_URL } from '../../cloudflare/seo.js';
import {
  copyKeyOf, pairedKeys, withPairs, copyUrlOf, sourceUrlOf, keyOfUrl, boxAt, moovFirst, pairToRemove, isCopyOf, bareEtag,
} from '../../cloudflare/aac96.js';
import { fakeBucket, fakeDatabase, fakeGithub, JWKS_URL } from './fakes.mjs';

const OWN = 'https://soutalahzan.com/';
const copyMeta = (source) => ({ by: 'aac96', source, sourceUrl: OWN + source, sourceEtag: 'x' });

test('theCopyIsTheSameNameWithM4a', () => {
  assert.equal(copyKeyOf('باسم الكربلائي/يا حسين.mp3'), 'باسم الكربلائي/يا حسين.m4a');
  assert.equal(copyKeyOf('a/b.MP3'), 'a/b.m4a');
  assert.equal(copyKeyOf('a/b.m4a'), null);
  assert.equal(copyKeyOf('a/b.mp3.jpg'), null);
  assert.equal(copyKeyOf(null), null);
});

test('eachHalfOfAPairNamesTheOther', () => {
  assert.deepEqual(pairedKeys('a/b.mp3'), ['a/b.m4a']);
  assert.deepEqual(pairedKeys('a/b.m4a'), ['a/b.mp3', 'a/b.MP3']);
  assert.deepEqual(pairedKeys('a/b.jpg'), []);
  assert.deepEqual(pairedKeys('a/b.opus'), []);
  const used = withPairs(new Set(['r/one.m4a', 'r/two.mp3', 'r/cover.jpg']));
  assert.deepEqual([...used].sort(), ['r/cover.jpg', 'r/one.MP3', 'r/one.m4a', 'r/one.mp3', 'r/two.m4a', 'r/two.mp3'].sort());
});

test('theTrackAddressChangesOnlyItsEnding', () => {
  // As written: encoded stays encoded, plain stays plain, so the way back is exact
  const encoded = `${OWN}%D8%A8%D8%A7%D8%B3%D9%85/%D9%8A%D8%A7%20%D8%AD%D8%B3%D9%8A%D9%86.mp3`;
  assert.equal(copyUrlOf(encoded), encoded.replace(/\.mp3$/, '.m4a'));
  assert.equal(copyUrlOf(`${OWN}باسم/يا حسين.MP3`), `${OWN}باسم/يا حسين.m4a`);
  assert.equal(sourceUrlOf(`${OWN}باسم/يا حسين.m4a`, 'باسم/يا حسين.MP3'), `${OWN}باسم/يا حسين.MP3`);
  // Not ours, not an MP3, or with a query: left alone
  assert.equal(copyUrlOf('https://example.com/a.mp3'), null);
  assert.equal(copyUrlOf(`${OWN}a.m4a`), null);
  assert.equal(copyUrlOf(`${OWN}a.mp3?x=1`), null);
  assert.equal(copyUrlOf(`${OWN}a.mp3#t`), null);
  assert.equal(keyOfUrl(encoded), 'باسم/يا حسين.mp3');
  assert.equal(keyOfUrl(`${OWN}a/../b.mp3`), 'b.mp3'); // URL resolves it first: no ".." left to reach
  assert.equal(keyOfUrl(`${OWN}a//b.mp3`), null);
  assert.equal(keyOfUrl('https://www.soutalahzan.com/a.mp3'), null);
});

test('anEtagWithoutQuotes', () => {
  assert.equal(bareEtag('"abc"'), 'abc');
  assert.equal(bareEtag('W/"abc"'), 'abc');
  assert.equal(bareEtag(undefined), '');
});

const box = (type, size) => { const b = new Uint8Array(16); new DataView(b.buffer).setUint32(0, size); b.set(new TextEncoder().encode(type), 4); return b; };
const reader = (boxes) => async (offset) => {
  let at = 0;
  for (const [type, size] of boxes) { if (at === offset) return box(type, size); at += size; }
  return new Uint8Array();
};

test('theIndexComesBeforeTheAudio', async () => {
  assert.deepEqual(boxAt(box('ftyp', 28)), { type: 'ftyp', size: 28 });
  assert.equal(boxAt(new Uint8Array(4)), null);
  assert.equal(await moovFirst(reader([['ftyp', 28], ['moov', 5000], ['mdat', 900000]])), true);
  assert.equal(await moovFirst(reader([['ftyp', 28], ['free', 8], ['moov', 5000], ['mdat', 9]])), true);
  assert.equal(await moovFirst(reader([['ftyp', 28], ['mdat', 900000], ['moov', 5000]])), false);
  assert.equal(await moovFirst(reader([['moov', 5000], ['mdat', 9]])), false); // no ftyp
  assert.equal(await moovFirst(async () => new TextEncoder().encode('ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000')), false); // an MP3
});

test('theOtherHalfGoesOnlyWhenItIsTheWorkflows', async () => {
  const r2 = fakeBucket();
  r2.add('r/a.mp3', 'mp3');
  r2.add('r/a.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('r/a.mp3') });
  r2.add('r/b.mp3', 'mp3');
  r2.add('r/b.m4a', 'aac', { contentType: 'audio/mp4' }); // an M4A someone uploaded: not ours
  r2.add('r/c.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('r/other.mp3') }); // says another file
  assert.equal(isCopyOf(await r2.head('r/a.m4a'), 'r/a.mp3'), true);
  assert.equal(isCopyOf(await r2.head('r/b.m4a'), 'r/b.mp3'), false);
  assert.deepEqual(await pairToRemove(r2, 'r/a.mp3'), ['r/a.m4a']);
  assert.deepEqual(await pairToRemove(r2, 'r/a.m4a'), ['r/a.mp3']);
  assert.deepEqual(await pairToRemove(r2, 'r/b.mp3'), []);
  assert.deepEqual(await pairToRemove(r2, 'r/b.m4a'), []);
  assert.deepEqual(await pairToRemove(r2, 'r/c.m4a'), []);
  assert.deepEqual(await pairToRemove(r2, 'r/cover.jpg'), []);
});

test('theUpkeepCountsBothHalvesAsUsed', () => {
  // scripts/library.mjs runs as a workflow step (no export to call): what it does with "used"
  const text = readFileSync(new URL('../library.mjs', import.meta.url), 'utf8');
  assert.match(text, /import \{ withPairs \} from '\.\.\/cloudflare\/aac96\.js';/);
  const walked = text.indexOf('playlists.forEach(walk);');
  const paired = text.indexOf('for (const key of withPairs(used)) used.add(key);');
  const decided = text.indexOf('used.has(');
  assert.ok(walked > 0 && paired > walked, 'pairs added once everything the database points to is in');
  assert.ok(decided > paired, 'and before anything is decided by it');
});

// ─── The endpoints ───────────────────────────────────────────────────────────

const ADMIN = '11111111-2222-4333-8444-555555555555';
const github = fakeGithub();
let database;
let bucket;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u === JWKS_URL) return Response.json(github.jwks);
  if (u === `${SUPABASE_URL}/auth/v1/user`) return Response.json({ id: ADMIN, app_metadata: { role: 'admin' } });
  const answer = database && (await database.handle(u, init));
  if (answer) return answer;
  throw new Error(`unexpected fetch ${u}`);
};
console.error = () => {};
const fresh = (tracks) => {
  bucket = fakeBucket();
  database = fakeDatabase(SUPABASE_URL, { audio_library: tracks, reciters: [], profiles: [] });
  return { R2: bucket, SUPABASE_SERVICE_ROLE_KEY: 'service' };
};
const adminPost = (path, body) => new Request(`https://web.soutalahzan.com${path}`, {
  method: 'POST', headers: { authorization: 'Bearer admin', 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('deletingATrackDeletesItsMp3BesideItsCopy', async () => {
  const { onRequestPost } = await import('../../functions/api/admin/delete-track.js');
  const env = fresh([{ id: 7, file_url: `${OWN}user_uploads/u/audio_1.m4a`, image_url: null }]);
  bucket.add('user_uploads/u/audio_1.mp3', 'mp3');
  bucket.add('user_uploads/u/audio_1.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('user_uploads/u/audio_1.mp3') });
  const res = await onRequestPost({ env, request: adminPost('/api/admin/delete-track', { id: 7 }) });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).filesRemoved, ['user_uploads/u/audio_1.m4a', 'user_uploads/u/audio_1.mp3']);
  // What remains: the library's change mark and the track's own details, kept first
  assert.deepEqual([...bucket.objects.keys()].map((k) => k.replace(/\/\d{4}-\d{2}-\d{2}\//, '/<day>/')).sort(),
    ['backups/removed-tracks/<day>/7.json', 'library/v1/changed.json']);
});

test('deletingATrackKeepsTheOtherHalfAnotherTrackUses', async () => {
  const { onRequestPost } = await import('../../functions/api/admin/delete-track.js');
  const env = fresh([
    { id: 7, file_url: `${OWN}user_uploads/u/audio_1.mp3`, image_url: null },
    { id: 8, file_url: `${OWN}user_uploads/u/audio_1.m4a`, image_url: null },
  ]);
  bucket.add('user_uploads/u/audio_1.mp3', 'mp3');
  bucket.add('user_uploads/u/audio_1.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('user_uploads/u/audio_1.mp3') });
  const res = await onRequestPost({ env, request: adminPost('/api/admin/delete-track', { id: 7 }) });
  assert.deepEqual((await res.json()).filesRemoved, ['user_uploads/u/audio_1.mp3']);
  assert.ok(bucket.objects.has('user_uploads/u/audio_1.m4a'));
});

test('deletingATrackKeepsAnM4aThatIsNotACopy', async () => {
  const { onRequestPost } = await import('../../functions/api/admin/delete-track.js');
  const env = fresh([{ id: 7, file_url: `${OWN}user_uploads/u/audio_1.mp3`, image_url: null }]);
  bucket.add('user_uploads/u/audio_1.mp3', 'mp3');
  bucket.add('user_uploads/u/audio_1.m4a', 'aac', { contentType: 'audio/mp4' });
  const res = await onRequestPost({ env, request: adminPost('/api/admin/delete-track', { id: 7 }) });
  assert.deepEqual((await res.json()).filesRemoved, ['user_uploads/u/audio_1.mp3']);
  assert.ok(bucket.objects.has('user_uploads/u/audio_1.m4a'));
});

const now = () => Math.floor(Date.now() / 1000);
const libraryToken = () => github.sign({
  iss: 'https://token.actions.githubusercontent.com', aud: 'soutalahzan-library', exp: now() + 300, nbf: now() - 5,
  repository: 'zafirai121/sout_al_ahzan_web', ref: 'refs/heads/main',
  workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/library.yml@refs/heads/main',
});
const workflowPost = (body) => new Request('https://web.soutalahzan.com/api/admin/library', {
  method: 'POST', headers: { authorization: `Bearer ${libraryToken()}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('theUpkeepDoesNotAddTheMp3OfATracksCopyAsAnotherTrack', async () => {
  const { onRequestPost } = await import('../../functions/api/admin/library.js');
  const env = fresh([{ id: 1, title: 'يا حسين', file_url: `${OWN}r/a.m4a`, image_url: null }]);
  bucket.add('r/a.mp3', 'mp3');
  bucket.add('r/a.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('r/a.mp3') });
  bucket.add('r/new.mp3', 'mp3');
  const twin = await onRequestPost({ env, request: workflowPost({ action: 'insert', rows: [{ title: 'يا حسين ٢', file_url: `${OWN}r/a.mp3` }] }) });
  assert.equal(twin.status, 400);
  assert.match((await twin.json()).error, /pair/);
  const other = await onRequestPost({ env, request: workflowPost({ action: 'insert', rows: [{ title: 'جديد', file_url: `${OWN}r/new.mp3` }] }) });
  assert.equal(other.status, 200);
  assert.equal((await other.json()).inserted.length, 1);
});

test('theUpkeepDoesNotDeleteTheMp3OfAnUploadsCopy', async () => {
  const { onRequestPost } = await import('../../functions/api/admin/library.js');
  const env = fresh([{ id: 1, title: 'رفع', file_url: `${OWN}user_uploads/u/audio_1.m4a`, image_url: null }]);
  bucket.add('user_uploads/u/audio_1.mp3', 'mp3', { daysOld: 10 });
  bucket.add('user_uploads/u/audio_1.m4a', 'aac', { contentType: 'audio/mp4', customMetadata: copyMeta('user_uploads/u/audio_1.mp3'), daysOld: 3 });
  bucket.add('user_uploads/u/audio_2.mp3', 'mp3', { daysOld: 10 }); // nobody's: goes
  const res = await onRequestPost({ env, request: workflowPost({ action: 'delete-uploads', keys: ['user_uploads/u/audio_1.mp3', 'user_uploads/u/audio_2.mp3'] }) });
  const out = await res.json();
  assert.deepEqual(out.deleted, ['user_uploads/u/audio_2.mp3']);
  assert.deepEqual(out.kept, [['user_uploads/u/audio_1.mp3', 'a track uses its pair']]);
  assert.ok(bucket.objects.has('user_uploads/u/audio_1.mp3'));
});
