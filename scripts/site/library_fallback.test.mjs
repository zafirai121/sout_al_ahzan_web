// The site's pages while the database refuses (its monthly allowance used up):
// their reads of the tracks and reciters answered from the library's files
// (src/lib/library_fallback.ts), through the same client the pages use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { answerFromFiles, libraryReader, withLibraryFallback } from '../../src/lib/library_fallback.ts';
import { searchPatterns, spacelessPattern, titleOrReciter } from '../../src/utils/arabic_search.ts';

const DB = 'https://db.example';
const track = (id, over = {}) => ({
  id, title: `مقطع ${id}`, file_name: null, reciter_name: 'باسم الكربلائي', reciter_id: 1, image_url: `https://soutalahzan.com/c/${id}.jpg`,
  file_url: `https://soutalahzan.com/a/${id}.mp3`, category: 'naei', duration: '4:05', listen_count: id * 10, user_id: null, album: '', ...over,
});
// As the files hold them: newest first
const tracks = [
  track(9, { title: 'يا حسين', listen_count: null }),
  track(8, { title: 'غصن الهيل', reciter_name: 'أحمد الساعدي', reciter_id: 2, album: 'عرس الشهادة' }),
  track(7, { title: 'مُصيبة كربلاء', category: 'dua', listen_count: 500 }),
  track(6, { reciter_name: null, reciter_id: null }),
  track(5, { album: 'عرس الشهادة' }),
];
const reciters = [
  { id: 1, name: 'باسم الكربلائي', image_url: 'https://soutalahzan.com/r/1.jpg' },
  { id: 2, name: 'أحمد الساعدي', image_url: '' },
  { id: 3, name: 'مجهول', image_url: null },
];
const files = { audio_library: tracks, reciters };

const REFUSED = { message: 'Service for this project is restricted due to the following violations: exceed_egress_quota.' };
/** The pages' client, the database answering [status]; what was asked of it and of the files. */
function pages({ database = () => Response.json(REFUSED, { status: 402 }), read = async () => files } = {}) {
  const asked = [];
  let filesRead = 0;
  const fetcher = async (input, init = {}) => {
    asked.push(`${init.method || 'GET'} ${String(input).replace(DB, '')}`);
    return database(String(input), init);
  };
  const client = createClient(DB, 'key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: withLibraryFallback(fetcher, () => { filesRead++; return read(); }) },
  });
  return { client, asked, filesRead: () => filesRead };
}
const ids = (rows) => rows.map((r) => r.id);

test('theDatabaseAnsweringNothingOfTheFilesIsRead', async () => {
  const p = pages({ database: () => Response.json([{ id: 77 }]) });
  const { data } = await p.client.from('audio_library').select('id').limit(1);
  assert.deepEqual(data, [{ id: 77 }]);
  assert.equal(p.filesRead(), 0);
  // An answer that is an answer, "no such column" say, is the page's own to deal with
  const wrong = pages({ database: () => Response.json({ message: 'column does not exist' }, { status: 400 }) });
  assert.equal((await wrong.client.from('audio_library').select('id')).error.message, 'column does not exist');
  assert.equal(wrong.filesRead(), 0);
});

test('theHomePagesShelvesFromTheFiles', async () => {
  const { client } = pages();
  const newest = await client.from('audio_library').select('id,title').order('id', { ascending: false }).limit(2);
  assert.equal(newest.error, null);
  assert.deepEqual(newest.data, [{ id: 9, title: 'يا حسين' }, { id: 8, title: 'غصن الهيل' }]);
  // As Postgres orders: descending puts the unknown first, unless told last
  assert.deepEqual(ids((await client.from('audio_library').select('id').order('listen_count', { ascending: false }).limit(2)).data), [9, 7]);
  assert.deepEqual(ids((await client.from('audio_library').select('id').order('listen_count', { ascending: false, nullsFirst: false }).limit(2)).data), [7, 8]);
  // Reciters with a photo: neither null nor empty
  assert.deepEqual(ids((await client.from('reciters').select('id,name,image_url').not('image_url', 'is', null).neq('image_url', '').order('id')).data), [1]);
  assert.deepEqual(ids((await client.from('audio_library').select('id').in('category', ['dua', 'أدعية ومناجاة']).order('id')).data), [7]);
});

test('aTrackAndAReciterFromTheFiles', async () => {
  const { client } = pages();
  const one = await client.from('audio_library').select('id,title,created_at,lyrics').eq('id', '8').maybeSingle();
  // What the files never hold (the words, the date) is not known: null
  assert.deepEqual(one.data, { id: 8, title: 'غصن الهيل', created_at: null, lyrics: null });
  assert.equal((await client.from('audio_library').select('id').eq('id', '4').maybeSingle()).data, null);
  assert.equal((await client.from('reciters').select('id,name').eq('id', 2).single()).data.name, 'أحمد الساعدي');
  assert.ok((await client.from('reciters').select('id').eq('id', 99).single()).error);
  const all = await client.from('audio_library').select('*').eq('id', 7).maybeSingle();
  assert.equal(all.data.category, 'dua');
  // Not equal, or more or less than, something unknown: neither, as Postgres has it
  assert.deepEqual(ids((await client.from('audio_library').select('id').neq('reciter_id', 1)).data), [8]);
  assert.deepEqual(ids((await client.from('audio_library').select('id').gt('id', 6).lt('id', 9)).data), [8, 7]);
  assert.deepEqual(ids((await client.from('audio_library').select('id').not('reciter_id', 'in', '(1)')).data), [8]);
});

test('pagesAndCountsFromTheFiles', async () => {
  const { client } = pages();
  const page = await client.from('audio_library').select('id', { count: 'exact' }).order('id', { ascending: true }).range(1, 2);
  assert.deepEqual([ids(page.data), page.count], [[6, 7], 5]);
  const only = await client.from('audio_library').select('id', { count: 'exact', head: true }).eq('reciter_id', 1);
  assert.deepEqual([only.count, only.error], [3, null]);
  // No more than a thousand rows at once, as the database gives
  const many = { audio_library: Array.from({ length: 1500 }, (_, i) => track(1500 - i)), reciters };
  const big = pages({ read: async () => many });
  assert.equal((await big.client.from('audio_library').select('id')).data.length, 1000);
  assert.equal((await big.client.from('audio_library').select('id').range(1000, 1999)).data.length, 500);
});

test('searchFindsTheSameWordsHoweverTheyAreWritten', async () => {
  const { client } = pages();
  const search = async (text) => {
    let q = client.from('audio_library').select('id', { count: 'exact' });
    for (const w of searchPatterns(text)) q = q.or(titleOrReciter(w));
    return ids((await q.order('id', { ascending: false })).data);
  };
  assert.deepEqual(await search('ياحسين'), [9]);
  assert.deepEqual(await search('مصيبه'), [7]);
  // One word in the title, the other in the reciter's name
  assert.deepEqual(await search('احمد الهيل'), [8]);
  assert.deepEqual(await search('لا شيء من هذا'), []);
  const spaceless = await client.from('audio_library').select('id').or(titleOrReciter(spacelessPattern('غصنالهيل')));
  assert.deepEqual(ids(spaceless.data), [8]);
  assert.deepEqual(ids((await client.from('reciters').select('id').neq('name', 'مجهول').filter('name', 'imatch', searchPatterns('احمد')[0])).data), [2]);
  assert.deepEqual(ids((await client.from('audio_library').select('id').ilike('reciter_name', '%الساعدي%')).data), [8]);
});

test('aQuestionTheFilesCannotAnswerKeepsTheDatabasesRefusal', async () => {
  const { client } = pages();
  for (const q of [
    client.from('reciters').select('id').order('created_at', { ascending: false }),
    client.from('audio_library').select('id').gte('created_at', '2026-12-01'),
    client.from('audio_library').select('id,no_such_column'),
    client.from('audio_library').select('id,reciters(name)'),
    client.from('audio_library').select('id').textSearch('title', 'x'),
  ]) {
    const { data, error } = await q;
    assert.equal(data, null);
    assert.match(error.message, /exceed_egress_quota/);
  }
});

test('aTrackAddedSinceTheFilesIsNotSaidToBeMissing', async () => {
  const { client } = pages();
  const since = await client.from('audio_library').select('id').eq('id', 10).maybeSingle();
  assert.match(since.error.message, /exceed_egress_quota/);
  // Older than the newest and not among them: gone
  const gone = await client.from('audio_library').select('id').eq('id', 4).maybeSingle();
  assert.deepEqual([gone.data, gone.error], [null, null]);
});

test('writesAndEveryOtherTableAreNeverAnsweredHere', async () => {
  const p = pages();
  for (const q of [
    p.client.from('audio_library').update({ title: 'x' }).eq('id', 9),
    p.client.from('audio_library').insert({ title: 'x' }),
    p.client.from('audio_library').delete().eq('id', 9),
    p.client.from('favorites').select('*').eq('user_id', 'u'),
    p.client.rpc('increment_listens', { row_id: 9 }),
  ]) assert.match((await q).error.message, /exceed_egress_quota/);
  assert.equal(p.filesRead(), 0);
  assert.equal(p.asked.length, 5);
});

test('theDatabaseOutOfReachOrFailingIsTheSame_AndNoConnectionAtAllSaysSo', async () => {
  const down = pages({ database: () => new Response('bad gateway', { status: 502 }) });
  assert.equal((await down.client.from('audio_library').select('id').limit(1)).data.length, 1);
  const lost = pages({ database: () => { throw new TypeError('Failed to fetch'); } });
  assert.equal((await lost.client.from('audio_library').select('id').limit(1)).data.length, 1);
  // The files out of reach too: what the database said, as before
  const offline = pages({ database: () => { throw new TypeError('Failed to fetch'); }, read: async () => { throw new Error('offline'); } });
  assert.match((await offline.client.from('audio_library').select('id')).error.message, /Failed to fetch/);
  const neither = pages({ read: async () => { throw new Error('no files'); } });
  assert.match((await neither.client.from('audio_library').select('id')).error.message, /exceed_egress_quota/);
  // Given up on by the page itself: nothing read for it
  const left = pages({ database: () => { throw new DOMException('left', 'AbortError'); } });
  assert.ok((await left.client.from('audio_library').select('id')).error);
  assert.equal(left.filesRead(), 0);
});

test('theFilesAreDownloadedOnceAndCheckedAgainstTheirPointer', async () => {
  let now = Date.parse('2026-12-29T12:00:00Z');
  const asked = [];
  let count = tracks.length;
  const cdn = async (url) => {
    asked.push(url.replace('https://soutalahzan.com/library/v1/', '').replace(/t=\d+/, 't=…'));
    if (url.includes('latest.json')) {
      return Response.json({
        // However long ago: the database refusing is why nothing newer was made
        version: 1, checked_at: '2026-12-01T00:00:00Z',
        tracks: { url: 'https://soutalahzan.com/library/v1/tracks-1.json', count }, reciters: { url: 'https://soutalahzan.com/library/v1/reciters-1.json', count: 3 },
      });
    }
    return Response.json(url.includes('tracks-') ? tracks : reciters);
  };
  const read = libraryReader(cdn, () => now);
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a, b);
  assert.equal(a.audio_library.length, 5);
  assert.deepEqual(asked.sort(), ['latest.json?t=…', 'reciters-1.json', 'tracks-1.json']);
  // An hour on: the pointer asked again
  now += 61 * 60 * 1000;
  await read();
  assert.equal(asked.length, 6);
  // A file short of what its pointer says is not read, and the next question tries again
  now += 61 * 60 * 1000;
  count = 6;
  await assert.rejects(read());
  count = 5;
  assert.equal((await read()).reciters.length, 3);
});

test('answerFromFilesSaysNullForWhatItDoesNotUnderstand', () => {
  const ask = (query, headers = {}) => answerFromFiles(files, new URL(`${DB}/rest/v1/audio_library?${query}`), new Headers(headers));
  assert.equal(ask('select=id&title=fts.x'), null);
  assert.equal(ask('select=id&and=(id.gt.1,id.lt.3)'), null);
  assert.equal(ask('select=id&or=(title.fts.x)'), null);
  assert.equal(ask('select=id&order=lyrics.asc'), null);
  assert.deepEqual(ids(ask('select=id&id=eq.9').rows), [9]);
});
