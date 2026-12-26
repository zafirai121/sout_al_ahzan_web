// The owner's two delete buttons, on the server: a track deleted for good
// (/api/admin/delete-track) and an empty reciter's page deleted
// (/api/admin/reciter, "empty-check" and "delete-empty"), and what search
// engines are told of an empty page (functions/reciter.js, functions/sitemap.xml.js).
// Nothing here reaches the real database or bucket: both are stood in for.
// node --test scripts/site/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPABASE_URL } from '../../cloudflare/seo.js';
import { getCaller } from '../../cloudflare/server-api.js';
import { keyForms, trackRecord, usedElsewhere } from '../../cloudflare/copies.js';
import { playlistWithout } from '../../cloudflare/recordings.js';
import { aliasesWithout, reciterKey } from '../../cloudflare/reciters.js';
import { fakeBucket, fakeDatabase } from './fakes.mjs';

const OWN = 'https://soutalahzan.com/';
const ADMIN = '11111111-2222-4333-8444-555555555555';
const LISTENER = '22222222-3333-4444-8555-666666666666';
const OTHER = '33333333-4444-4555-8666-777777777777';

// Who each token is, as Supabase would answer it
const USERS = {
  admin: { id: ADMIN, app_metadata: { role: 'admin' } },
  // A role a person can write on their own account: never the owner's
  'says-admin': { id: LISTENER, app_metadata: {}, user_metadata: { role: 'admin' } },
  listener: { id: LISTENER, app_metadata: {} },
  guest: { id: OTHER, app_metadata: {}, is_anonymous: true },
};

let database;
let bucket;
let failing = null; // a table whose every request fails, when set
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === `${SUPABASE_URL}/auth/v1/user`) {
    const token = new Headers(init.headers).get('authorization')?.replace(/^Bearer\s+/i, '');
    return USERS[token] ? Response.json(USERS[token]) : new Response('{}', { status: 401 });
  }
  if (failing && u.startsWith(`${SUPABASE_URL}/rest/v1/${failing}`)) return new Response('relation "secret_table" leaked detail', { status: 500 });
  const answer = database && (await database.handle(u, init));
  // As PostgREST: a change sends nothing back unless asked to
  const asked = (new Headers(init.headers).get('prefer') || '').includes('return=representation');
  if (answer && ['PATCH', 'DELETE'].includes((init.method || '').toUpperCase()) && !asked) return new Response(null, { status: 204 });
  if (answer) return answer;
  throw new Error(`unexpected fetch ${u}`);
};
console.error = () => {};

const fresh = (tables) => {
  failing = null;
  bucket = fakeBucket();
  database = fakeDatabase(SUPABASE_URL, {
    audio_library: [], reciters: [], profiles: [], favorites: [], user_playlists: [], follows: [], ...tables,
  });
  return { R2: bucket, SUPABASE_SERVICE_ROLE_KEY: 'service' };
};
const post = (path, body, token = 'admin') => new Request(`https://web.soutalahzan.com${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
  body: JSON.stringify(body),
});
const deleteTrack = async (env, body, token) => {
  const { onRequestPost } = await import('../../functions/api/admin/delete-track.js');
  return onRequestPost({ env, request: post('/api/admin/delete-track', body, token) });
};
const reciterAction = async (env, body, token) => {
  const { onRequestPost } = await import('../../functions/api/admin/reciter.js');
  return onRequestPost({ env, request: post('/api/admin/reciter', body, token) });
};
const backupsIn = () => [...bucket.objects.keys()].filter((k) => k.startsWith('backups/'));
const readBackup = (key) => JSON.parse(new TextDecoder().decode(bucket.objects.get(key).bytes));

// ─── Who the owner is ────────────────────────────────────────────────────────

test('theOwnerIsTheAdminRoleInAppMetadataOnly', async () => {
  const asked = (token) => getCaller(new Request('https://x/', { headers: { authorization: `Bearer ${token}` } }));
  assert.equal((await asked('admin')).isAdmin, true);
  assert.equal((await asked('says-admin')).isAdmin, false, 'user_metadata is the account holder\'s own to write');
  assert.equal((await asked('listener')).isAdmin, false);
  assert.equal((await asked('guest')).isAdmin, false);
  assert.equal(await getCaller(new Request('https://x/')), null);
});

test('bothButtonsRefuseAnyoneButTheOwnerAndChangeNothing', async () => {
  for (const [token, status] of [[null, 401], ['nobody', 401], ['listener', 403], ['guest', 403], ['says-admin', 403]]) {
    const env = fresh({
      audio_library: [{ id: 7, file_url: `${OWN}user_uploads/u/audio_7.mp3`, image_url: null }],
      reciters: [{ id: 274, name: 'Haider Al Ebrahimy', image_url: null }],
    });
    bucket.add('user_uploads/u/audio_7.mp3', 'mp3');
    assert.equal((await deleteTrack(env, { id: 7 }, token)).status, status, `delete-track as ${token}`);
    assert.equal((await reciterAction(env, { action: 'empty-check', id: 274 }, token)).status, status, `empty-check as ${token}`);
    assert.equal((await reciterAction(env, { action: 'delete-empty', id: 274, followers: 0 }, token)).status, status, `delete-empty as ${token}`);
    assert.equal(database.tables.audio_library.length, 1);
    assert.equal(database.tables.reciters.length, 1);
    assert.ok(bucket.objects.has('user_uploads/u/audio_7.mp3'));
    assert.equal(database.calls.length, 0, 'not one request to the database');
  }
});

// ─── A playlist without the track ────────────────────────────────────────────

test('aPlaylistLosesOnlyTheDeletedTrackHoweverItIsWritten', () => {
  const tracks = ['cloud_12', 'cloud_120', 12, '12', 'cloud_5', 'local_12', 'cloud_12x', { id: 12 }, null, 'cloud_7'];
  assert.deepEqual(playlistWithout(tracks, 12), ['cloud_120', 'cloud_5', 'local_12', 'cloud_12x', { id: 12 }, null, 'cloud_7']);
  assert.equal(playlistWithout(['cloud_5', 'cloud_7'], 12), null, 'unchanged: not written');
  assert.equal(playlistWithout(null, 12), null);
  assert.deepEqual(playlistWithout(['cloud_12'], 12), [], 'an emptied playlist stays, empty');
});

// ─── A file another track, reciter or account uses ───────────────────────────

const ARABIC = 'user_uploads/حيدر البياتي/غلاف يا حسين.jpg';

test('aKeyIsLookedForInEveryWayALinkWritesIt', () => {
  const forms = keyForms(ARABIC);
  assert.ok(forms.includes(ARABIC), 'as is');
  assert.ok(forms.includes('user_uploads/%D8%AD%D9%8A%D8%AF%D8%B1%20%D8%A7%D9%84%D8%A8%D9%8A%D8%A7%D8%AA%D9%8A/%D8%BA%D9%84%D8%A7%D9%81%20%D9%8A%D8%A7%20%D8%AD%D8%B3%D9%8A%D9%86.jpg'), 'encoded');
  assert.ok(forms.includes('user_uploads/حيدر%20البياتي/غلاف%20يا%20حسين.jpg'), 'only its spaces encoded');
  assert.ok(forms.some((f) => f.includes('%d8%ad')), 'small letters');
  assert.ok(keyForms('Haider_ Al-Bayati/a b.mp3').includes('Haider_%20Al-Bayati/a%20b.mp3'));
  assert.deepEqual(keyForms('user_uploads/u/audio_1.mp3'), ['user_uploads/u/audio_1.mp3'], 'one form when nothing to encode');
});

test('aCoverIsFoundUsedHoweverAnotherTrackWritesItsLink', async () => {
  const encoded = ARABIC.split('/').map(encodeURIComponent).join('/');
  const ways = {
    'as is': `${OWN}${ARABIC}`,
    encoded: `${OWN}${encoded}`,
    'only spaces encoded': `${OWN}${ARABIC.replace(/ /g, '%20')}`,
    'small letters': `${OWN}${encoded.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase())}`,
    'www host': `https://www.soutalahzan.com/${encoded}`,
  };
  for (const [way, link] of Object.entries(ways)) {
    const env = fresh({ audio_library: [{ id: 8, file_url: `${OWN}user_uploads/u/b.mp3`, image_url: link }] });
    assert.equal(await usedElsewhere(env, ARABIC), true, way);
  }
  const env = fresh({ audio_library: [{ id: 8, file_url: `${OWN}user_uploads/u/b.mp3`, image_url: `${OWN}user_uploads/other.jpg` }] });
  assert.equal(await usedElsewhere(env, ARABIC), false, 'no one: free to go');
});

test('aCoverThatIsAReciterPhotoOrAnAccountPictureIsUsed', async () => {
  let env = fresh({ reciters: [{ id: 3, name: 'رادود', image_url: `${OWN}${ARABIC}` }] });
  assert.equal(await usedElsewhere(env, ARABIC), true, 'a reciter\'s photo');
  env = fresh({ profiles: [{ id: OTHER, avatar_url: `${OWN}${ARABIC.replace(/ /g, '%20')}` }] });
  assert.equal(await usedElsewhere(env, ARABIC), true, 'an account\'s picture');
});

test('whenTheDatabaseCannotTellAFileIsKept', async () => {
  for (const table of ['audio_library', 'reciters', 'profiles']) {
    const env = fresh({});
    failing = table;
    assert.equal(await usedElsewhere(env, ARABIC), true, table);
  }
});

test('aLongKeyIsAskedInSeveralShortRequests', async () => {
  const long = `user_uploads/${'قصيدة طويلة جداً '.repeat(12)}.jpg`;
  const env = fresh({ audio_library: [{ id: 8, file_url: null, image_url: `${OWN}${long}` }] });
  assert.equal(await usedElsewhere(env, long), true);
  for (const call of database.calls) assert.ok(encodeURIComponent(call.query).length < 7000, 'each address short enough');
});

// ─── The track's own backup ──────────────────────────────────────────────────

test('theBackupHoldsTheTracksOwnDetailsAndNoAccount', () => {
  const kept = trackRecord({
    id: 7, title: 'يا حسين', reciter_name: 'رادود', reciter_id: 3, file_url: 'f', image_url: 'i', listen_count: 9,
    user_id: LISTENER, uploaded_by: LISTENER, updated_by: ADMIN, user_email: 'x@y', profile_id: OTHER,
  });
  assert.deepEqual(kept, { id: 7, title: 'يا حسين', reciter_name: 'رادود', reciter_id: 3, file_url: 'f', image_url: 'i', listen_count: 9 });
});

// ─── Deleting a track for good ───────────────────────────────────────────────

const SHARED_COVER = `${OWN}${ARABIC.split('/').map(encodeURIComponent).join('/')}`;
const track7 = () => ({
  id: 7, title: 'يا حسين', reciter_name: 'حيدر البياتي', reciter_id: 3, user_id: LISTENER, listen_count: 40,
  file_url: `${OWN}Haider_ Al-Bayati/يا حسين.mp3`, image_url: `${OWN}${ARABIC}`,
});

test('deletingATrackTakesItAndItsOwnFilesAndLeavesWhatOthersUse', async () => {
  const env = fresh({
    audio_library: [track7(), { id: 8, title: 'غيره', file_url: `${OWN}user_uploads/u/b.mp3`, image_url: SHARED_COVER, user_id: OTHER }],
    favorites: [
      { user_id: LISTENER, poem_id: 'cloud_7' }, { user_id: OTHER, poem_id: 'cloud_7' }, { user_id: OTHER, poem_id: 'cloud_8' },
    ],
    user_playlists: [
      { user_id: LISTENER, id: 'pl_1', title: 'قائمتي', tracks: ['cloud_8', 'cloud_7', 'local_3', 'cloud_70'] },
      // Another account's playlist with the same id, without the track: untouched
      { user_id: OTHER, id: 'pl_1', title: 'قائمته', tracks: ['cloud_8'] },
      { user_id: OTHER, id: 'pl_2', title: 'أخرى', tracks: [7, 'cloud_9'] },
    ],
  });
  bucket.add('Haider_ Al-Bayati/يا حسين.mp3', 'mp3');
  bucket.add(ARABIC, 'jpg', { contentType: 'image/jpeg' });
  for (const size of [192, 384, 640]) {
    bucket.add(`thumbs/${size}/Haider_ Al-Bayati/يا حسين.mp3`, 'x');
    bucket.add(`thumbs/${size}/${ARABIC}`, 'x');
  }

  const res = await deleteTrack(env, { id: 7 });
  assert.equal(res.status, 200);
  const done = await res.json();
  assert.deepEqual(done, { deleted: 7, likes: 2, filesRemoved: ['Haider_ Al-Bayati/يا حسين.mp3'], playlists: 2 });

  assert.deepEqual(database.tables.audio_library.map((t) => t.id), [8]);
  assert.deepEqual(database.tables.favorites, [{ user_id: OTHER, poem_id: 'cloud_8' }], 'its likes gone, others kept');
  const lists = Object.fromEntries(database.tables.user_playlists.map((p) => [`${p.user_id}/${p.id}`, p]));
  assert.deepEqual(lists[`${LISTENER}/pl_1`].tracks, ['cloud_8', 'local_3', 'cloud_70']);
  assert.equal(lists[`${LISTENER}/pl_1`].title, 'قائمتي');
  assert.deepEqual(lists[`${OTHER}/pl_1`].tracks, ['cloud_8']);
  assert.deepEqual(lists[`${OTHER}/pl_2`].tracks, ['cloud_9']);

  // Its audio and the audio's small copies gone; the cover another track uses kept, with its copies
  assert.ok(!bucket.objects.has('Haider_ Al-Bayati/يا حسين.mp3'));
  for (const size of [192, 384, 640]) assert.ok(!bucket.objects.has(`thumbs/${size}/Haider_ Al-Bayati/يا حسين.mp3`));
  assert.ok(bucket.objects.has(ARABIC));
  for (const size of [192, 384, 640]) assert.ok(bucket.objects.has(`thumbs/${size}/${ARABIC}`));

  // Its own details kept first, no account's
  const [backup] = backupsIn();
  assert.match(backup, /^backups\/removed-tracks\/\d{4}-\d{2}-\d{2}\/7\.json$/);
  const saved = readBackup(backup);
  assert.equal(saved.removed.title, 'يا حسين');
  assert.equal(saved.keptInstead, null);
  const text = JSON.stringify(saved);
  for (const someone of [LISTENER, OTHER, ADMIN]) assert.ok(!text.includes(someone), 'no account in the public bucket');
  assert.ok(!/likes|playlist|favorites/i.test(text));
  assert.ok(bucket.objects.has('library/v1/changed.json'), 'the library\'s files made again');
});

test('deletingATrackKeepsACoverThatIsAReciterPhoto', async () => {
  const env = fresh({
    audio_library: [{ ...track7(), image_url: `${OWN}user_uploads/r/photo.jpg` }],
    reciters: [{ id: 3, name: 'حيدر البياتي', image_url: `${OWN}user_uploads/r/photo.jpg` }],
  });
  bucket.add('Haider_ Al-Bayati/يا حسين.mp3', 'mp3');
  bucket.add('user_uploads/r/photo.jpg', 'jpg');
  const res = await deleteTrack(env, { id: 7 });
  assert.deepEqual((await res.json()).filesRemoved, ['Haider_ Al-Bayati/يا حسين.mp3']);
  assert.ok(bucket.objects.has('user_uploads/r/photo.jpg'));
});

test('deletingATrackTakesItsOwnCoverWhenNoOneElseUsesIt', async () => {
  const env = fresh({ audio_library: [track7()] });
  bucket.add('Haider_ Al-Bayati/يا حسين.mp3', 'mp3');
  bucket.add(ARABIC, 'jpg');
  bucket.add(`thumbs/192/${ARABIC}`, 'x');
  const res = await deleteTrack(env, { id: 7 });
  assert.deepEqual((await res.json()).filesRemoved, ['Haider_ Al-Bayati/يا حسين.mp3', ARABIC]);
  assert.ok(!bucket.objects.has(ARABIC));
  assert.ok(!bucket.objects.has(`thumbs/192/${ARABIC}`));
});

test('deletingATrackNeverTakesTheLibrarysOwnFiles', async () => {
  const env = fresh({ audio_library: [{ id: 7, file_url: `${OWN}library/v1/tracks.json`, image_url: `${OWN}backups/x.json` }] });
  bucket.add('library/v1/tracks.json', '[]');
  bucket.add('backups/x.json', '{}');
  const res = await deleteTrack(env, { id: 7 });
  assert.deepEqual((await res.json()).filesRemoved, []);
  assert.ok(bucket.objects.has('library/v1/tracks.json'));
  assert.ok(bucket.objects.has('backups/x.json'));
});

test('aTrackThatIsNotThereOrABadIdChangesNothing', async () => {
  const env = fresh({ audio_library: [track7()] });
  assert.equal((await deleteTrack(env, { id: 99 })).status, 404);
  for (const id of [0, -3, 1.5, 'abc', null, '7 or 1=1']) assert.equal((await deleteTrack(env, { id })).status, 400, JSON.stringify(id));
  assert.equal(database.tables.audio_library.length, 1);
  assert.equal(backupsIn().length, 0);
});

test('whenTheDatabaseRefusesTheDeleteTheFilesStayAndNoDetailIsSaid', async () => {
  const env = fresh({ audio_library: [track7()], favorites: [{ user_id: LISTENER, poem_id: 'cloud_7' }] });
  bucket.add('Haider_ Al-Bayati/يا حسين.mp3', 'mp3');
  const realHandle = database.handle;
  database.handle = async (u, init = {}) => ((init.method === 'DELETE' && u.includes('/audio_library?'))
    ? new Response('permission denied for table audio_library', { status: 403 }) : realHandle(u, init));
  const res = await deleteTrack(env, { id: 7 });
  assert.equal(res.status, 502);
  const body = await res.text();
  assert.ok(!/permission|audio_library|detail/.test(body), body);
  assert.ok(bucket.objects.has('Haider_ Al-Bayati/يا حسين.mp3'), 'its file kept with its row');
  assert.equal(database.tables.favorites.length, 1, 'its likes kept with its row');
});

// ─── An empty reciter's page ─────────────────────────────────────────────────

const PHOTO = `${OWN}user_uploads/reciters/haider ebrahimy.jpg`;
const emptyPage = (more = {}) => fresh({
  reciters: [
    { id: 225, name: 'مجهول', image_url: null },
    { id: 243, name: 'ميرزا الابراهيمي', image_url: null },
    { id: 274, name: 'Haider Al Ebrahimy', image_url: PHOTO },
  ],
  audio_library: [{ id: 1, title: 'قصيدة', reciter_id: 243, reciter_name: 'ميرزا الابراهيمي', file_url: `${OWN}user_uploads/u/1.mp3`, image_url: null }],
  follows: [
    { follower_id: LISTENER, followed_reciter_id: 274 },
    { follower_id: OTHER, followed_reciter_id: 274 },
    { follower_id: OTHER, followed_reciter_id: 243 },
  ],
  ...more,
});

test('anEmptyPageIsCheckedWithItsFollowersCounted', async () => {
  const env = emptyPage();
  const res = await reciterAction(env, { action: 'empty-check', id: 274 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { reciter: { id: 274, name: 'Haider Al Ebrahimy' }, empty: true, followers: 2, deletable: true });
  assert.ok(database.calls.every((c) => c.method === 'GET'), 'the check only reads');
  assert.equal(bucket.puts.length, 0);
});

test('theUnknownPageIsNeverDeleted', async () => {
  const env = emptyPage({ reciters: [{ id: 225, name: 'مجهول', image_url: null }, { id: 300, name: ' مجهول ', image_url: null }] });
  for (const id of [225, 300]) {
    const check = await (await reciterAction(env, { action: 'empty-check', id })).json();
    assert.equal(check.deletable, false, `${id}`);
    assert.equal((await reciterAction(env, { action: 'delete-empty', id, followers: 0 })).status, 400, `${id}`);
  }
  assert.equal(database.tables.reciters.length, 2);
});

test('aPageAnyTrackIsOnOrCarriesTheNameOfIsNotEmpty', async () => {
  const cases = {
    'a track on it': { id: 9, reciter_id: 274, reciter_name: 'اسم آخر' },
    'a track carrying its name': { id: 9, reciter_id: 243, reciter_name: 'Haider Al Ebrahimy' },
    'a track with no page, its name written otherwise': { id: 9, reciter_id: null, reciter_name: '  haider al ebrahimy ' },
    'a track with no page, a name that goes to it': { id: 9, reciter_id: null, reciter_name: 'حيدر الابراهيمي' },
  };
  for (const [what, track] of Object.entries(cases)) {
    const env = emptyPage();
    database.tables.audio_library.push({ title: 't', file_url: `${OWN}user_uploads/u/9.mp3`, image_url: null, ...track });
    // Kept by each name's key (cloudflare/reciters.js)
    bucket.add('site/reciter-aliases.json', JSON.stringify({ [reciterKey('حيدر الابراهيمي')]: 274 }), { contentType: 'application/json' });
    const check = await (await reciterAction(env, { action: 'empty-check', id: 274 })).json();
    assert.equal(check.empty, false, what);
    assert.equal(check.deletable, false, what);
    assert.equal((await reciterAction(env, { action: 'delete-empty', id: 274, followers: 2 })).status, 409, what);
    assert.equal(database.tables.reciters.length, 3, what);
    assert.equal(database.tables.follows.length, 3, what);
  }
  // The page with 891 tracks
  const env = emptyPage();
  assert.equal((await reciterAction(env, { action: 'delete-empty', id: 243, followers: 1 })).status, 409);
});

test('whenAReadFailsThePageIsNotDeleted', async () => {
  for (const table of ['audio_library', 'follows']) {
    const env = emptyPage();
    failing = table;
    const res = await reciterAction(env, { action: 'delete-empty', id: 274, followers: 2 });
    assert.equal(res.status, 502, table);
    assert.ok(!(await res.text()).includes('secret_table'), 'no database words');
    assert.equal(database.tables.reciters.length, 3, table);
  }
});

test('moreFollowersThanTheOwnerWasShownStopsTheDelete', async () => {
  const env = emptyPage();
  const res = await reciterAction(env, { action: 'delete-empty', id: 274, followers: 1 });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'followers changed', followers: 2 });
  assert.equal(database.tables.reciters.length, 3);
  assert.equal(database.tables.follows.length, 3);
  assert.equal((await reciterAction(env, { action: 'delete-empty', id: 274 })).status, 400, 'the count shown is required');
});

test('deletingAnEmptyPageTakesItsFollowsNamesRowPhotoAndCutout', async () => {
  const env = emptyPage();
  const photoKey = 'user_uploads/reciters/haider ebrahimy.jpg';
  bucket.add(photoKey, 'jpg', { contentType: 'image/jpeg' });
  bucket.add(`thumbs/384/${photoKey}`, 'x');
  bucket.add('site/reciter-aliases.json', JSON.stringify({ [reciterKey('حيدر الابراهيمي')]: 274, [reciterKey('ميرزا')]: 243 }), { contentType: 'application/json' });
  bucket.add('cutouts/index.json', JSON.stringify({ 274: { url: `${OWN}cutouts/reciter-274-ab12.webp` }, 243: { url: `${OWN}cutouts/reciter-243-cd34.webp` } }), { contentType: 'application/json' });
  bucket.add('cutouts/reciter-274-ab12.webp', 'webp');
  bucket.add('cutouts/reciter-243-cd34.webp', 'webp');

  const res = await reciterAction(env, { action: 'delete-empty', id: 274, followers: 2 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    deleted: 274, name: 'Haider Al Ebrahimy', followers: 2, files: [photoKey, 'cutouts/reciter-274-ab12.webp'],
  });
  assert.deepEqual(database.tables.reciters.map((r) => r.id), [225, 243]);
  assert.deepEqual(database.tables.follows, [{ follower_id: OTHER, followed_reciter_id: 243 }], 'only its follows gone');
  assert.deepEqual(database.tables.audio_library.map((t) => t.id), [1], 'no track touched');
  assert.ok(!bucket.objects.has(photoKey));
  assert.ok(!bucket.objects.has(`thumbs/384/${photoKey}`));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bucket.objects.get('site/reciter-aliases.json').bytes)), { [reciterKey('ميرزا')]: 243 });
  const cutouts = JSON.parse(new TextDecoder().decode(bucket.objects.get('cutouts/index.json').bytes));
  assert.deepEqual(Object.keys(cutouts), ['243']);
  assert.ok(!bucket.objects.has('cutouts/reciter-274-ab12.webp'));
  assert.ok(bucket.objects.has('cutouts/reciter-243-cd34.webp'));

  const [backup] = backupsIn();
  assert.match(backup, /^backups\/reciters\/deleted-274-\d+\.json$/);
  const text = new TextDecoder().decode(bucket.objects.get(backup).bytes);
  assert.deepEqual(JSON.parse(text).deleted, { id: 274, name: 'Haider Al Ebrahimy', image_url: PHOTO });
  for (const someone of [LISTENER, OTHER]) assert.ok(!text.includes(someone), 'no follower in the public bucket');
  assert.ok(bucket.objects.has('library/v1/changed.json'), 'the library\'s files made again');
});

test('anEmptyPagesPhotoAnotherUsesIsKept', async () => {
  const env = emptyPage();
  database.tables.audio_library[0].image_url = PHOTO.replace(/ /g, '%20');
  bucket.add('user_uploads/reciters/haider ebrahimy.jpg', 'jpg');
  const res = await reciterAction(env, { action: 'delete-empty', id: 274, followers: 2 });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).files, []);
  assert.ok(bucket.objects.has('user_uploads/reciters/haider ebrahimy.jpg'));
});

test('anEmptyPageWithoutFollowersAsksNothingOfFollows', async () => {
  const env = emptyPage({ follows: [] });
  const res = await reciterAction(env, { action: 'delete-empty', id: 274, followers: 0 });
  assert.equal(res.status, 200);
  assert.ok(!database.calls.some((c) => c.table === 'follows' && c.method === 'DELETE'));
  assert.equal((await reciterAction(env, { action: 'empty-check', id: 274 })).status, 404, 'gone');
});

test('theAliasesLoseOnlyTheNamesOfTheDeletedPage', () => {
  assert.deepEqual(aliasesWithout({ a: 274, b: '274', c: 243 }, 274), { c: 243 });
  assert.deepEqual(aliasesWithout(null, 274), {});
});

// ─── What search engines are told ────────────────────────────────────────────

async function reciterPageFor(id, answer) {
  const { onRequestGet } = await import('../../functions/reciter.js');
  const realFetch = globalThis.fetch;
  globalThis.HTMLRewriter ??= class { on() { return this; } transform(res) { return res; } };
  globalThis.fetch = async (url) => answer(String(url));
  try {
    const next = async () => new Response('<html><head><title>t</title></head><body></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    return await onRequestGet({ request: new Request(`https://web.soutalahzan.com/reciter?id=${id}`, { headers: { 'user-agent': 'Googlebot/2.1' } }), next });
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('anEmptyReciterPageIsNotFoundForSearchEngines', async () => {
  const res = await reciterPageFor(274, (u) => Response.json(u.includes('/reciters?') ? [{ id: 274, name: 'Haider Al Ebrahimy', image_url: null }] : []));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, follow');
});

test('aReciterPageWhoseTracksCouldNotBeReadIsNotCalledNotFound', async () => {
  const res = await reciterPageFor(243, (u) => (u.includes('/reciters?')
    ? Response.json([{ id: 243, name: 'ميرزا الابراهيمي', image_url: null }])
    : new Response('down', { status: 503 })));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), null);
});

test('aReciterPageWithTracksOnlyByNameStaysAPage', async () => {
  const res = await reciterPageFor(31, (u) => {
    if (u.includes('/reciters?')) return Response.json([{ id: 31, name: 'باسم الكربلائي', image_url: null }]);
    if (u.includes('reciter_name=eq.')) return Response.json([{ id: 5, title: 'قصيدة', album: null }]);
    return Response.json([]);
  });
  assert.equal(res.status, 200);
});
