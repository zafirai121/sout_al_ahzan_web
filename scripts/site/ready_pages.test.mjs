// What the edge pages need of the library, made ready beside the apps' files:
// the sitemap, each reciter's tracks and each track's row
// (cloudflare/ready_pages.js, functions/sitemap.xml.js, reciter.js, track.js,
// api/new-releases.js): the same pages as from the database, without asking it
// for whole lists, and still there while it refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerFromFiles } from '../../src/lib/library_fallback.ts';
import { APPS_TRUST_MS, PREFIX, fileName } from '../../cloudflare/library_snapshot.js';
import { PAGES_KEY, checkPages, makePages, readyPages } from '../../cloudflare/ready_pages.js';
import { SETTINGS_KEY } from '../../cloudflare/release-settings.js';
import { onRequestGet as reciterGet } from '../../functions/reciter.js';
import { onRequestGet as sitemapGet } from '../../functions/sitemap.xml.js';
import { onRequestGet as trackGet } from '../../functions/track.js';
import { onRequestGet as newReleasesGet } from '../../functions/api/new-releases.js';
import { fakeBucket } from './fakes.mjs';

const DB = 'https://ckhtndmrcypkqrpjlzli.supabase.co';
const RECITERS = [
  { id: 14, name: 'محمد باقر الخاقاني', image_url: 'https://soutalahzan.com/r/14.jpg' },
  { id: 15, name: 'باسم الكربلائي', image_url: null },
  { id: 16, name: 'بلا مقاطع', image_url: null },
  { id: 17, name: 'مجهول', image_url: null },
];
// 1,250 tracks, newest first, with gaps between ids, two releases, and counts
const TRACKS = Array.from({ length: 1250 }, (_, i) => {
  const id = 5000 - i * 3;
  const reciter = RECITERS[i % 5 === 0 ? 1 : i % 11 === 0 ? 3 : 0];
  return {
    id, title: `قصيدة ${id}`, file_name: `${id}.mp3`, reciter_name: reciter.name, reciter_id: reciter.id,
    image_url: `https://soutalahzan.com/c/${id}.jpg`, file_url: `https://soutalahzan.com/a/${id}.mp3`, category: 'naei', duration: '4:05',
    listen_count: i % 7 === 0 ? null : (id * 37) % 501, user_id: null, album: i % 4 === 0 ? 'عرس الشهادة' : i % 4 === 1 ? 'هداك الله' : null,
  };
});
const created = {
  tracks: new Map(TRACKS.map((t) => [t.id, t.id > 4900 ? '2026-12-29T08:00:00+00:00' : '2026-10-01T08:00:00+00:00'])),
  reciters: new Map(RECITERS.map((r) => [r.id, r.id === 15 ? '2026-12-29T08:00:00+00:00' : '2026-01-01T08:00:00+00:00'])),
};
const HASH = 'a'.repeat(64);
const iso = (ms) => new Date(ms).toISOString();

/** The edge around the functions: a database (or one that refuses) and the bucket, with the ready files or without. */
async function edge({ ready = true, checkedAt = Date.now() - 60_000, refuses = false, tracks = TRACKS } = {}) {
  const r2 = fakeBucket();
  if (ready) {
    const { index, files } = await makePages({ tracks: TRACKS, reciters: RECITERS, created, contentHash: HASH, checkedAt: iso(checkedAt) });
    for (const f of files) r2.add(PREFIX + f.name, f.body);
    r2.add(PAGES_KEY, JSON.stringify(index));
  }
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    assert.equal(u.origin, DB);
    asked.push(decodeURIComponent(u.pathname.split('/').pop() + u.search));
    if (refuses) return Response.json({ message: 'exceed_egress_quota' }, { status: 402 });
    const answer = answerFromFiles({ audio_library: tracks, reciters: RECITERS }, u);
    assert.ok(answer, `asked of the database: ${u.search}`);
    const table = u.pathname.endsWith('reciters') ? 'reciters' : 'tracks';
    const rows = answer.rows.map((r) => ({ ...r, ...('created_at' in r && { created_at: created[table].get(r.id) }), ...('lyrics' in r && { lyrics: 'يا حسين\nيا مظلوم' }) }));
    return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json', 'content-range': `0-0/${answer.total}` } });
  };
  // The page's own HTML with what is put in it, as text
  globalThis.HTMLRewriter = class {
    constructor() { this.put = ''; }
    on(selector, handler) {
      if (selector === 'head') handler.element({ append: (html) => { this.put += html; } });
      if (selector === '[data-seo-slot]') handler.element({ setAttribute() {}, setInnerContent: (html) => { this.put += html; } });
      return this;
    }
    transform(res) { return new Response(this.put, { status: res.status, headers: res.headers }); }
  };
  const next = async () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const open = async (handler, path) => {
    const waiting = [];
    const res = await handler({ request: new Request(`https://web.soutalahzan.com${path}`), env: { R2: r2 }, next, waitUntil: (p) => waiting.push(p) });
    await Promise.all(waiting);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  return { r2, asked, open };
}

test('eachPartIsReadAloneAndIsWhatWentIn', async () => {
  const { r2 } = await edge();
  const ready = await readyPages({ R2: r2 });
  assert.equal(ready.fresh, true);
  const reciter = await ready.reciter('15');
  assert.equal(reciter.name, 'باسم الكربلائي');
  assert.deepEqual(reciter.tracks.map((t) => t.id), TRACKS.filter((t) => t.reciter_id === 15).map((t) => t.id).reverse());
  assert.equal(await ready.reciter('999'), null);
  for (const id of [TRACKS[0].id, TRACKS[700].id, TRACKS.at(-1).id]) {
    const row = await ready.track(String(id));
    assert.equal(row.title, `قصيدة ${id}`);
    assert.equal(row.created_at, created.tracks.get(id));
  }
  // An id between two that are there, before the first and after the last
  for (const id of [TRACKS[0].id - 1, 1, 9999]) assert.equal(await ready.track(String(id)), null);
  assert.equal(await readyPages({}), null);
  assert.equal(await readyPages({ R2: fakeBucket() }), null);
});

test('theTrackPageIsTheSameWithOnlyItsOwnRowAsked', async () => {
  for (const id of [TRACKS[0].id, TRACKS[4].id, TRACKS[601].id, TRACKS.at(-1).id]) {
    const before = await edge({ ready: false });
    const old = await before.open(trackGet, `/track?id=${id}`);
    const now = await edge();
    const page = await now.open(trackGet, `/track?id=${id}`);
    assert.equal(page.status, 200);
    assert.equal(page.text, old.text, `track ${id}`);
    assert.ok(before.asked.length >= 5);
    assert.equal(now.asked.length, 1, now.asked.join('\n'));
    assert.match(page.text, /يا مظلوم/);
  }
});

test('theReciterPageIsTheSameWithNothingAsked', async () => {
  for (const id of [14, 15]) {
    const old = await (await edge({ ready: false })).open(reciterGet, `/reciter?id=${id}`);
    const now = await edge();
    const page = await now.open(reciterGet, `/reciter?id=${id}`);
    assert.equal(page.status, 200);
    assert.equal(page.text, old.text, `reciter ${id}`);
    assert.deepEqual(now.asked, []);
  }
  // No track of theirs in the files, or not in them at all: the database says whether there is such a page
  const empty = await edge();
  assert.equal((await empty.open(reciterGet, '/reciter?id=16')).status, 404);
  assert.equal((await empty.open(reciterGet, '/reciter?id=999')).status, 404);
  assert.ok(empty.asked.length >= 2);
});

test('theSitemapIsTheSameWithNothingAsked', async () => {
  const old = await (await edge({ ready: false })).open(sitemapGet, '/sitemap.xml');
  const now = await edge();
  const page = await now.open(sitemapGet, '/sitemap.xml');
  assert.equal(page.text, old.text);
  assert.deepEqual(now.asked, []);
  assert.match(page.headers.get('content-type'), /application\/xml/);
  assert.equal(page.headers.get('cache-control'), old.headers.get('cache-control'));
  assert.equal((page.text.match(/\/track\?id=/g) || []).length, TRACKS.length);
  assert.match(page.text, /reciter\?id=14</);
  assert.doesNotMatch(page.text, /reciter\?id=1[67]</); // no tracks; not a reciter
});

test('theDatabaseRefusing_ThePagesStayAsTheyWereMade', async () => {
  // However long ago
  const old = await edge({ refuses: true, checkedAt: Date.now() - 20 * APPS_TRUST_MS });
  const id = TRACKS[601].id;
  const track = await old.open(trackGet, `/track?id=${id}`);
  assert.equal(track.status, 200);
  assert.match(track.text, new RegExp(`<title>قصيدة ${id} `));
  assert.match(track.text, /محمد باقر الخاقاني/);
  assert.doesNotMatch(track.text, /يا مظلوم|undefined|null/);
  assert.match(track.text, new RegExp(`track\\?id=${TRACKS[602].id}"`)); // its neighbours
  const reciter = await old.open(reciterGet, '/reciter?id=14');
  assert.equal(reciter.status, 200);
  assert.match(reciter.text, /محمد باقر الخاقاني/);
  assert.equal(((await old.open(sitemapGet, '/sitemap.xml')).text.match(/\/track\?id=/g) || []).length, TRACKS.length);
  // Not in the files: it may be new, so search engines are told to come back, not that it is gone
  for (const [handler, path] of [[trackGet, '/track?id=9999'], [reciterGet, '/reciter?id=999'], [reciterGet, '/reciter?id=16']]) {
    const page = await old.open(handler, path);
    assert.equal(page.status, 503, path);
    assert.equal(page.headers.get('retry-after'), '300');
  }
});

test('filesNotCheckedForADayAreLeftForTheDatabase', async () => {
  const now = await edge({ checkedAt: Date.now() - APPS_TRUST_MS - 60_000 });
  await now.open(reciterGet, '/reciter?id=14');
  assert.ok(now.asked.length >= 2);
  now.asked.length = 0;
  await now.open(sitemapGet, '/sitemap.xml');
  assert.ok(now.asked.length >= 2);
  now.asked.length = 0;
  await now.open(trackGet, `/track?id=${TRACKS[3].id}`);
  assert.ok(now.asked.length >= 5);
});

test('theNewestReleasesStayWhileTheDatabaseRefuses_WithTheOwnersChoices', async () => {
  const live = JSON.parse((await (await edge()).open(newReleasesGet, '/api/new-releases')).text);
  const down = await edge({ refuses: true });
  assert.deepEqual(JSON.parse((await down.open(newReleasesGet, '/api/new-releases')).text), live);
  assert.ok(live.length >= 3);
  down.r2.add(SETTINGS_KEY, JSON.stringify({ hidden: ['15'], open: { 14: 'هداك الله' }, covers: {} }));
  const chosen = JSON.parse((await down.open(newReleasesGet, '/api/new-releases')).text);
  assert.equal(chosen.some((c) => c.reciterId === '15'), false);
  assert.equal(chosen.find((c) => c.reciterId === '14').album, 'هداك الله');
  // Neither to be had: as before
  assert.equal((await (await edge({ ready: false, refuses: true })).open(newReleasesGet, '/api/new-releases')).status, 502);
});

test('anIndexIsPutInPlaceOnlyWhenWhatItSaysHolds', async () => {
  const { index } = await makePages({ tracks: TRACKS, reciters: RECITERS, created, contentHash: HASH, checkedAt: iso(Date.now()) });
  assert.equal(checkPages(index), null);
  assert.match(checkPages({ ...index, version: 2 }), /version/);
  assert.match(checkPages({ ...index, checked_at: iso(Date.now() + 3_600_000) }), /checked_at/);
  assert.match(checkPages({ ...index, content_hash: 'x' }), /content_hash/);
  assert.match(checkPages({ ...index, count: 12 }), /tracks/);
  assert.match(checkPages({ ...index, sitemap: { ...index.sitemap, sha256: 'x' } }), /sitemap/);
  assert.match(checkPages({ ...index, reciters: { ...index.reciters, 14: [0, index.pages.bytes + 1] } }), /reciters/);
  assert.match(checkPages({ ...index, reciters: { ...index.reciters, x: [0, 1] } }), /reciters/);
  assert.match(checkPages({ ...index, tracks: [[1, 2, -1, 5]] }), /tracks/);
  assert.match(checkPages({ ...index, newest: [0] }), /newest/);
  assert.equal(checkPages(null) === null, false);
  // Small enough to be read on every page
  assert.ok(JSON.stringify(index).length < 20_000);
  assert.match(fileName('sitemap', HASH), /^sitemap-a{16}\.xml$/);
});
