import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PER_DAY, PROMPT, UNIT_BREAKS, LyricsError, alignLyrics, audioMime, audioSource, cleanLines, durationSeconds,
  failedOn, failureMark, generateRequest, linesMatch, lyricUnits, noteLyricsRequest, overLyricsLimit, parseClock, promptFor, textKey, tooLong,
} from '../../cloudflare/lyrics.js';
import { activeLine, lyricsSearchUrl } from '../../src/lib/synced_lyrics.ts';
import { MAX_TEXT, SUBMITS_PER_DAY, cleanLyricsText, cleanSourceUrl, textProblem } from '../../cloudflare/lyrics_submit.js';
import { timedLinesOk } from '../../cloudflare/lyrics.js';
import { refusedByTheDatabase } from './fakes.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('clockTimesBecomeSeconds', () => {
  assert.equal(parseClock('00:12'), 12);
  assert.equal(parseClock('1:05.5'), 65.5);
  assert.equal(parseClock('75:30'), 4530);
  assert.equal(parseClock('1:02:03'), 3723);
  assert.equal(parseClock('٠١:٣٠'), 90);
  assert.equal(parseClock(42.5), 42.5);
  assert.equal(parseClock('42'), 42);
  for (const bad of ['', '1:75', '1:60:00', 'abc', null, -3, '12:3a']) assert.equal(parseClock(bad), null, String(bad));
  assert.equal(durationSeconds('10:41'), 641);
  assert.equal(durationSeconds('1:15:00'), 4500);
  assert.equal(durationSeconds(null), null);
  assert.equal(durationSeconds('0:00'), null);
});

test('aWrittenPoemBreaksIntoTheLinesSung', () => {
  const poem = 'يا حسينُ   يا مظلوم\r\n\n  السلام  عليك *** يا أبا عبد الله\n***\n—\nلبيك\tيا حسين';
  assert.deepEqual(lyricUnits(poem), ['يا حسينُ', 'يا مظلوم', 'السلام عليك', 'يا أبا عبد الله', 'لبيك', 'يا حسين']);
  // Diacritics stay as written
  assert.equal(lyricUnits('أَنا دَوم')[0], 'أَنا دَوم');
  assert.deepEqual(lyricUnits(''), []);
  assert.deepEqual(lyricUnits(null), []);
  assert.deepEqual(lyricUnits('*** — ...'), []);
  // A paragraph with no line breaks is cut between words, nothing lost
  const long = Array.from({ length: 80 }, (_, i) => `كلمة${i}`).join(' ');
  const cut = lyricUnits(long);
  assert.ok(cut.length > 1 && cut.every((u) => u.length <= 120));
  assert.equal(cut.join(' '), long);
  // A mark of the words: the same for the same words, another for others
  assert.equal(textKey(['a', 'b']), textKey(['a', 'b']));
  assert.notEqual(textKey(['a', 'b']), textKey(['a', 'c']));
  assert.match(textKey(['يا حسين']), /^[0-9a-f]{8}$/);
});

test('geminiGivesNumbersAndTheWrittenWordsAreShown', () => {
  const units = ['السلام عليك', 'يا حسين يا مظلوم', 'لبيك'];
  const lines = cleanLines([
    { time: '00:20', line: 2 },
    { time: '00:05', line: 1, text: 'كلمات اخترعها' },
    { time: 'later', line: 3 },
    { time: '00:30', line: 9 },
    { time: '00:31', line: 0 },
    { time: '00:32', line: 1.5 },
    { time: '09:00', line: 3 },
    'not a line',
    { time: '00:20', line: '3' },
    { time: '00:20', line: 2 },
    { time: '01:00', line: 2 },
  ], units, 300);
  assert.deepEqual(lines, [
    { time: 5, text: 'السلام عليك' },
    { time: 20, text: 'يا حسين يا مظلوم' },
    { time: 20, text: 'لبيك' },
    { time: 60, text: 'يا حسين يا مظلوم' },
  ]);
  // Whatever Gemini says, every word shown is one written
  assert.ok(lines.every((l) => units.includes(l.text)));
  assert.equal(linesMatch(lines, units), true);
  assert.equal(linesMatch(lines, ['السلام عليك', 'لبيك']), false);
  assert.equal(linesMatch([], units), false);
  assert.deepEqual(cleanLines('not json', units), []);
  assert.deepEqual(cleanLines([{ time: '0:01', line: 1 }], null), []);
});

test('onlyOurOwnFilesAreRead', () => {
  assert.deepEqual(audioSource('https://soutalahzan.com/user_uploads/u1/audio_1_x.mp3'), { kind: 'r2', key: 'user_uploads/u1/audio_1_x.mp3' });
  assert.deepEqual(audioSource('https://soutalahzan.com/a%20b/%D9%84.m4a'), { kind: 'r2', key: 'a b/ل.m4a' });
  assert.equal(audioSource('https://ckhtndmrcypkqrpjlzli.supabase.co/storage/v1/object/public/audio/x.mp3').kind, 'url');
  for (const other of ['https://evil.example/x.mp3', 'https://soutalahzan.com.evil.example/x.mp3', 'http://soutalahzan.com/x.mp3', 'https://soutalahzan.com/', 42, null]) {
    assert.equal(audioSource(other), null, String(other));
  }
  // Dots in the address are resolved as the address itself is (a key never names a folder above)
  assert.deepEqual(audioSource('https://soutalahzan.com/a/%2E%2E/b.mp3'), { kind: 'r2', key: 'b.mp3' });
  assert.equal(audioMime('x.mp3', 'audio/mpeg'), 'audio/mpeg');
  assert.equal(audioMime('x.m4a', 'application/octet-stream'), 'audio/mp4');
  assert.equal(audioMime('x.opus', ''), 'audio/opus');
  assert.equal(tooLong(30 * 60, 0), false);
  assert.equal(tooLong(30 * 60 + 1, 0), true);
  assert.equal(tooLong(null, 50 * 1024 * 1024), true);
  // The admin (the studio): up to an hour
  assert.equal(tooLong(33 * 60 + 15, 0, true), false);
  assert.equal(tooLong(60 * 60, 0, true), false);
  assert.equal(tooLong(60 * 60 + 1, 0, true), true);
  assert.equal(tooLong(null, 50 * 1024 * 1024, true), false);
  assert.equal(tooLong(null, 81 * 1024 * 1024, true), true);
});

test('theRequestGivesTheNumberedLinesAndAsksForNumbersOnly', () => {
  const units = ['السلام عليك', 'يا حسين'];
  const req = generateRequest('gemini-2.5-flash', 'https://g/files/abc', 'audio/mpeg', units);
  assert.deepEqual(req.contents[0].parts[0], { fileData: { mimeType: 'audio/mpeg', fileUri: 'https://g/files/abc' } });
  assert.equal(req.contents[0].parts[1].text, `${PROMPT}\n1. السلام عليك\n2. يا حسين`);
  assert.equal(promptFor(units), req.contents[0].parts[1].text);
  assert.equal(req.generationConfig.responseMimeType, 'application/json');
  assert.equal(req.generationConfig.responseSchema.type, 'ARRAY');
  // No room for words in the answer
  assert.deepEqual(req.generationConfig.responseSchema.items.required, ['time', 'line']);
  assert.deepEqual(Object.keys(req.generationConfig.responseSchema.items.properties), ['time', 'line']);
  assert.equal(req.generationConfig.responseSchema.items.properties.line.type, 'INTEGER');
  assert.deepEqual(req.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  // 3.x refuses a budget: a level only when one is set
  assert.equal(generateRequest('gemini-3.5-flash', 'u', 'audio/mpeg', units).generationConfig.thinkingConfig, undefined);
  assert.deepEqual(generateRequest('gemini-3.5-flash', 'u', 'audio/mpeg', units, 'LOW').generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  assert.equal(generateRequest('gemini-3.5-flash', 'u', 'audio/mpeg', units, 'lots').generationConfig.thinkingConfig, undefined);
});

test('theBatchScriptAsksTheSameWords', () => {
  const py = read('scripts/batch_lyrics.py');
  assert.ok(py.includes(PROMPT), 'scripts/batch_lyrics.py must send PROMPT exactly');
  assert.ok(py.includes(UNIT_BREAKS), 'scripts/batch_lyrics.py must split the written words with UNIT_BREAKS');
  // The mark of a failure, and the errors that are no track's fault
  assert.match(py, /return \[\{"failed": text_key\(units\)\}\]/);
  const mayPass = /MAY_PASS = new Set\(\[([\d, ]+)\]\)/.exec(read('cloudflare/lyrics.js'))[1];
  assert.ok(py.includes(`MAY_PASS = {${mayPass}}`), 'scripts/batch_lyrics.py must hold the same MAY_PASS');
  assert.match(read('scripts/requirements.txt'), /^google-genai/m);
});

// A bucket listed as R2 lists (sorted, after startAfter, within prefix)
const bucket = () => {
  const keys = new Map();
  return {
    keys,
    put: async (k, v) => { keys.set(k, v); },
    list: async ({ prefix, startAfter, limit }) => ({
      objects: [...keys.keys()].sort().filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter)).slice(0, limit).map((key) => ({ key })),
    }),
  };
};
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

test('fiveADayForAnAccountAHundredForTheSite', async () => {
  const r2 = bucket();
  for (let i = 0; i < PER_DAY.account; i++) {
    assert.equal(await overLyricsLimit(r2, 'u1', NOW), null);
    await noteLyricsRequest(r2, 'u1', String(i), NOW - HOUR + i);
  }
  assert.equal(await overLyricsLimit(r2, 'u1', NOW), 'account');
  assert.equal(await overLyricsLimit(r2, 'u2', NOW), null);
  // A day later they count no more
  assert.equal(await overLyricsLimit(r2, 'u1', NOW + 24 * HOUR), null);
  for (let i = PER_DAY.account; i < PER_DAY.site; i++) await noteLyricsRequest(r2, `u${i}`, String(i), NOW - HOUR + i);
  assert.equal(await overLyricsLimit(r2, 'someone-new', NOW), 'site');
});

// Gemini answered here: the steps it is asked, in order. [hold]: a promise its answer waits for
function fakeGemini({ answer, status = 200, state = 'ACTIVE', finishReason = 'STOP', hold = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    const u = String(url);
    if (u.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=1' } });
    if (u.includes('upload_id=1')) return Response.json({ file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'audio/mpeg', state } });
    if (u.endsWith('/v1beta/files/abc') && init.method === 'DELETE') return new Response('{}');
    if (u.endsWith('/v1beta/files/abc')) return Response.json({ state: 'ACTIVE' });
    if (u.includes(':generateContent')) {
      await hold;
      if (status !== 200) return new Response('{"error":{"message":"internal words"}}', { status });
      return Response.json({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(answer ?? [{ time: '00:03', line: 1 }]) }] } }] });
    }
    throw new Error(`unexpected ${u}`);
  };
  return { calls, fetchImpl };
}
const args = (fetchImpl) => ({ apiKey: 'k', units: ['يا حسين'], body: 'bytes', size: 5, mimeType: 'audio/mpeg', name: 'track-1', fetchImpl, wait: async () => {} });

test('uploadedAskedAndDeleted', async () => {
  const g = fakeGemini({ state: 'PROCESSING' });
  assert.deepEqual(await alignLyrics(args(g.fetchImpl)), [{ time: '00:03', line: 1 }]);
  const [start, upload, poll, generate, del] = g.calls;
  assert.match(JSON.parse(generate.body).contents[0].parts[1].text, /\n1\. يا حسين$/);
  assert.equal(start.headers['x-goog-upload-protocol'], 'resumable');
  assert.equal(start.headers['x-goog-upload-header-content-length'], '5');
  assert.equal(upload.headers['x-goog-upload-command'], 'upload, finalize');
  assert.equal(upload.body, 'bytes');
  assert.equal(poll.method, 'GET');
  assert.match(generate.url, /\/v1beta\/models\/gemini-3\.5-flash:generateContent$/);
  assert.equal(del.method, 'DELETE');
  // The key goes in its header, to Google only, never in an address
  assert.ok(g.calls.every((c) => c.url.startsWith('https://generativelanguage.googleapis.com/') && !c.url.includes('key=')));
  assert.ok(g.calls.filter((c) => !c.url.includes('upload_id')).every((c) => c.headers['x-goog-api-key'] === 'k'));
});

test('busyIsTriedAgainRefusedIsNotAndTheFileGoesEitherWay', async () => {
  for (const [opts, retry] of [[{ status: 429 }, true], [{ status: 503 }, true], [{ status: 400 }, false], [{ finishReason: 'RECITATION' }, false], [{ finishReason: 'SAFETY' }, false]]) {
    const g = fakeGemini(opts);
    const err = await alignLyrics(args(g.fetchImpl)).catch((e) => e);
    assert.ok(err instanceof LyricsError, JSON.stringify(opts));
    assert.equal(err.retry, retry, JSON.stringify(opts));
    assert.ok(!err.message.includes('internal words'));
    assert.equal(g.calls.at(-1).method, 'DELETE', JSON.stringify(opts));
    // Busy is asked twice more before giving up; a refusal is not asked again
    assert.equal(g.calls.filter((c) => c.url.includes(':generateContent')).length, retry ? 3 : 1, JSON.stringify(opts));
  }
  const g = fakeGemini();
  await assert.rejects(alignLyrics({ ...args(g.fetchImpl), model: 'x/../../evil' }), /bad model/);
  // Nothing written, nothing sent
  await assert.rejects(alignLyrics({ ...args(g.fetchImpl), units: [] }), /no written lines/);
  assert.equal(g.calls.length, 0);
});

test('busyForAMomentStillGetsTheWords', async () => {
  const g = fakeGemini();
  let busy = 2;
  const flaky = async (url, init) => (String(url).includes(':generateContent') && busy-- > 0 ? new Response('{}', { status: 503 }) : g.fetchImpl(url, init));
  assert.deepEqual(await alignLyrics(args(flaky)), [{ time: '00:03', line: 1 }]);
});

test('theLineBeingSungIsFound', () => {
  const lines = [{ time: 5, text: 'a' }, { time: 10, text: 'b' }, { time: 10, text: 'c' }, { time: 20, text: 'd' }];
  assert.equal(activeLine(lines, 0), -1);
  assert.equal(activeLine(lines, 4.9), 0); // a moment early, as the eye reads ahead
  assert.equal(activeLine(lines, 9), 0);
  assert.equal(activeLine(lines, 10), 2);
  assert.equal(activeLine(lines, 19.5), 2);
  assert.equal(activeLine(lines, 999), 3);
  assert.equal(activeLine([], 10), -1);
});

// ---------- The endpoint, with Supabase, the bucket and Gemini answered here ----------
globalThis.FixedLengthStream = class {
  constructor() {
    const t = new TransformStream();
    this.readable = t.readable;
    this.writable = t.writable;
  }
};

// [refuse]: what the database answers a change it won't take (or throws), null when it takes it
function world({ row, caller = { id: 'u1' }, gemini = {}, refuse = () => null }) {
  const r2 = bucket();
  r2.get = async (key) => (key === 'user_uploads/u1/a.mp3' ? { body: new Blob(['bytes']).stream(), size: 5, httpMetadata: { contentType: 'audio/mpeg' } } : null);
  const g = fakeGemini(gemini);
  const patches = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('/auth/v1/user')) return caller ? Response.json(caller) : new Response('{}', { status: 401 });
    if (u.includes('generativelanguage')) return g.fetchImpl(url, init);
    if (u.includes('/rest/v1/audio_library')) {
      if (init.method === 'PATCH') {
        const fields = JSON.parse(init.body);
        patches.push({ url: u, fields });
        const refused = refusedByTheDatabase(fields) ?? refuse(fields);
        if (refused) return refused;
        const status = /lyrics_status=eq\.(\w+)/.exec(u)?.[1];
        const at = /lyrics_updated_at=eq\.([^&]+)/.exec(u)?.[1];
        const match = (!status || row.lyrics_status === status)
          && (!at || row.lyrics_updated_at === at)
          && (!u.includes('lyrics_updated_at=is.null') || row.lyrics_updated_at == null);
        if (match) Object.assign(row, fields);
        return Response.json(match ? [{ id: 1 }] : []);
      }
      return Response.json(row ? [{ ...row }] : []);
    }
    throw new Error(`unexpected ${u}`);
  };
  return { r2, g, patches, env: { R2: r2, SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k' } };
}
const { onRequestGet, onRequestPost, LEFT_MS } = await import('../../functions/api/lyrics.js');
const post = (env, id = 1, token = 't') =>
  onRequestPost({ env, request: new Request('https://x/api/lyrics', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify({ id }) }) });
const POEM = 'يا حسين\nيا مظلوم';
const baseRow = () => ({ status: 'public', user_id: 'u9', file_url: 'https://soutalahzan.com/user_uploads/u1/a.mp3', duration: '4:10', lyrics: POEM, lyrics_status: 'none', synced_lyrics: null, lyrics_updated_at: null });
const getLyrics = async () => (await onRequestGet({ request: new Request('https://x/api/lyrics?id=1') })).json();

test('aSignedInListenerGetsTheWrittenWordsTimedAndKept', async () => {
  const row = baseRow();
  const w = world({ row, gemini: { answer: [{ time: '00:03', line: 1 }, { time: '00:09', line: 2 }, { time: '00:15', line: 1 }] } });
  console.error = () => {};
  // Before: the written words, not yet timed
  assert.deepEqual(await getLyrics(), { status: 'none', text: POEM });
  const res = await post(w.env);
  assert.equal(res.status, 200);
  const lines = [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }, { time: 15, text: 'يا حسين' }];
  const done = { status: 'done', lines, source: 'aligned_from_text', text: POEM };
  assert.deepEqual(await res.json(), done);
  assert.equal(row.lyrics_status, 'done');
  assert.deepEqual(row.synced_lyrics, lines);
  // Timed from the words written: said so, and the written words are never touched
  assert.equal(row.lyrics_sync_source, 'aligned_from_text');
  assert.equal(row.lyrics, POEM);
  assert.equal(w.patches.some((p) => 'lyrics' in p.fields), false);
  assert.equal(w.patches[0].fields.lyrics_status, 'processing');
  // Gemini was given the lines, numbered
  const asked = JSON.parse(w.g.calls.find((c) => c.url.includes(':generateContent')).body);
  assert.match(asked.contents[0].parts[1].text, /\n1\. يا حسين\n2\. يا مظلوم$/);
  // Counted against the account and the site
  assert.equal([...w.r2.keys.keys()].filter((k) => k.startsWith('lyrics/')).length, 2);
  // And read by anyone after
  const got = await onRequestGet({ request: new Request('https://x/api/lyrics?id=1') });
  assert.deepEqual(await got.json(), done);
  assert.equal(got.headers.get('cache-control'), 'no-store');
});

test('noWordsWrittenNothingToShowAndNothingAsked', async () => {
  for (const lyrics of [null, '', '   \n ***']) {
    const row = { ...baseRow(), lyrics };
    const w = world({ row });
    assert.deepEqual(await getLyrics(), { status: 'none', text: '' });
    const res = await post(w.env);
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), { error: 'no text', status: 'none', text: '' });
    assert.equal(w.g.calls.length, 0);
    assert.equal(w.patches.length, 0);
  }
  // Lines timed once are not shown when the words have been taken away
  world({ row: { ...baseRow(), lyrics: null, lyrics_status: 'done', synced_lyrics: [{ time: 3, text: 'يا حسين' }] } });
  assert.deepEqual(await getLyrics(), { status: 'none', text: '' });
});

test('changedWordsAreTimedAgain', async () => {
  const row = { ...baseRow(), lyrics: 'يا حسين\nيا عباس', lyrics_status: 'done', synced_lyrics: [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }], lyrics_updated_at: '2026-12-01T00:00:00.000+00:00' };
  const w = world({ row, gemini: { answer: [{ time: '00:04', line: 2 }] } });
  // 'يا مظلوم' is no longer written: those lines are not shown
  assert.deepEqual(await getLyrics(), { status: 'none', text: 'يا حسين\nيا عباس' });
  assert.deepEqual(await (await post(w.env)).json(), { status: 'done', lines: [{ time: 4, text: 'يا عباس' }], source: 'aligned_from_text', text: 'يا حسين\nيا عباس' });
  // Taken only as it was read
  assert.match(w.patches[0].url, /lyrics_status=eq\.done&lyrics_updated_at=eq\.2026-12-01T00:00:00\.000\+00:00/);
});

test('guestsStrangersAndTheLongAreTurnedAway', async () => {
  assert.equal((await post(world({ row: baseRow(), caller: null }).env, 1, '')).status, 401);
  assert.equal((await post(world({ row: baseRow(), caller: { id: 'g', is_anonymous: true } }).env)).status, 403);
  assert.equal((await post(world({ row: baseRow() }).env, 'abc')).status, 400);
  assert.equal((await post(world({ row: { ...baseRow(), duration: '31:00' } }).env)).status, 413);
  assert.equal((await post(world({ row: { ...baseRow(), file_url: 'https://evil.example/a.mp3' } }).env)).status, 422);
  // Not yet public: as if it were not there, but to its uploader
  assert.equal((await post(world({ row: { ...baseRow(), status: 'pending' } }).env)).status, 404);
  assert.equal((await post(world({ row: { ...baseRow(), status: 'pending', user_id: 'u1' } }).env)).status, 200);
});

test('oneRequestPerTrackAtATime', async () => {
  const row = { ...baseRow(), lyrics_status: 'processing', lyrics_updated_at: new Date().toISOString() };
  const w = world({ row });
  const res = await post(w.env);
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { status: 'processing', text: POEM });
  assert.deepEqual(await getLyrics(), { status: 'processing', text: POEM });
  assert.equal(w.g.calls.length, 0);
  // A lock left by a request that died long ago is taken again
  row.lyrics_updated_at = new Date(Date.now() - 20 * 60_000).toISOString();
  assert.equal((await post(w.env)).status, 200);
});

test('busyGeminiLeavesItFreeARefusalMarksItFailed', async () => {
  const busy = baseRow();
  assert.equal((await post(world({ row: busy, gemini: { status: 429 } }).env)).status, 503);
  assert.equal(busy.lyrics_status, 'none');
  const refused = baseRow();
  const res = await post(world({ row: refused, gemini: { finishReason: 'RECITATION' } }).env);
  assert.deepEqual(await res.json(), { status: 'failed', text: POEM });
  assert.equal(refused.lyrics_status, 'failed');
  // As a list, the only thing the database takes there
  assert.deepEqual(refused.synced_lyrics, [{ failed: textKey(['يا حسين', 'يا مظلوم']) }]);
  // No written line heard, or only numbers not in the list: failed too
  for (const answer of [[], [{ time: '00:03', line: 7 }]]) {
    const silent = baseRow();
    await post(world({ row: silent, gemini: { answer } }).env);
    assert.equal(silent.lyrics_status, 'failed');
  }
  // A failed one is not tried again on a listener's request
  const w = world({ row: refused });
  assert.deepEqual(await (await post(w.env)).json(), { status: 'failed', text: POEM });
  assert.deepEqual(await getLyrics(), { status: 'failed', text: POEM });
  assert.equal(w.g.calls.length, 0);
  // Unless its words have been changed since
  refused.lyrics = 'يا حسين\nيا مظلوم\nيا عباس';
  assert.deepEqual(await getLyrics(), { status: 'none', text: refused.lyrics });
  assert.equal((await post(w.env)).status, 200);
  assert.equal(refused.lyrics_status, 'done');
});

test('aFailureKeptTheOldWayIsStillKnown', async () => {
  const units = ['يا حسين', 'يا مظلوم'];
  assert.equal(failedOn(failureMark(units), units), true);
  assert.equal(failedOn({ failed: textKey(units) }, units), true);
  for (const other of [null, undefined, [], {}, [{ time: 3, text: 'يا حسين' }], failureMark(['يا عباس'])]) assert.equal(failedOn(other, units), false, JSON.stringify(other));
  const w = world({ row: { ...baseRow(), lyrics_status: 'failed', synced_lyrics: { failed: textKey(units) } } });
  assert.deepEqual(await getLyrics(), { status: 'failed', text: POEM });
  assert.deepEqual(await (await post(w.env)).json(), { status: 'failed', text: POEM });
  assert.equal(w.g.calls.length, 0);
});

test('theSitesOwnFaultIsNotTheTracksFailure', async () => {
  // The key (401, 403), the account's credit (402), the model (404, or a name that can't be one): the track is left free
  const faults = [401, 402, 403, 404].map((status) => [{ status }, {}]);
  for (const [gemini, env] of [...faults, [{}, { GEMINI_MODEL: 'No Such Model' }]]) {
    const row = baseRow();
    const res = await post({ ...world({ row, gemini }).env, ...env });
    const why = JSON.stringify([gemini, env]);
    assert.equal(res.status, 503, why);
    assert.deepEqual(await res.json(), { status: 'none', error: 'busy' }, why);
    assert.equal(row.lyrics_status, 'none', why);
    assert.equal(row.synced_lyrics, null, why);
  }
  // A request Gemini won't take is the track's: not sent again
  const row = baseRow();
  await post(world({ row, gemini: { status: 400 } }).env);
  assert.equal(row.lyrics_status, 'failed');
});

test('aRefusedSaveNeverLeavesTheTrackLocked', async () => {
  const quiet = console.error;
  const said = [];
  console.error = (...words) => said.push(words.join(' '));
  /** The first change to [status] is refused ([how]), the next ones are taken */
  const once = (status, how) => {
    let left = 1;
    return (fields) => (fields.lyrics_status === status && left-- > 0 ? how() : null);
  };
  const refusal = () => Response.json({ message: 'violates check constraint "internal_name"' }, { status: 400 });
  const dropped = () => { throw new TypeError('connection dropped by internal_name'); };
  try {
    for (const how of [refusal, dropped]) {
      // The mark of a failure: this listener is told, and the track is free
      let row = baseRow();
      let res = await post(world({ row, gemini: { finishReason: 'RECITATION' }, refuse: once('failed', how) }).env);
      assert.deepEqual(await res.json(), { status: 'failed', text: POEM });
      assert.equal(row.lyrics_status, 'none');
      // The lines timed: free to be timed again
      row = baseRow();
      res = await post(world({ row, refuse: once('done', how) }).env);
      assert.equal(res.status, 503);
      assert.equal(row.lyrics_status, 'none');
      // Timed again by the admin and failed: still timed, its lines as they were
      row = timedRow();
      res = await postBody(world({ row, caller: ADMIN, gemini: { finishReason: 'RECITATION' }, refuse: once('done', how) }).env, { id: 1, forceResync: true });
      assert.equal((await res.json()).status, 'done');
      assert.equal(row.lyrics_status, 'done');
      assert.deepEqual(row.synced_lyrics, TIMED);
      // Too long, known only once its file is opened
      row = { ...baseRow(), duration: null };
      const long = world({ row, refuse: once('none', how) });
      long.r2.get = async () => ({ body: new Blob(['bytes']).stream(), size: 41 * 1024 * 1024, httpMetadata: {} });
      assert.equal((await post(long.env)).status, 413);
      assert.equal(row.lyrics_status, 'none');
    }
    // Too long for the admin too, on a track already timed: still timed
    const kept = { ...timedRow(), duration: null };
    const longer = world({ row: kept, caller: ADMIN });
    longer.r2.get = async () => ({ body: new Blob(['bytes']).stream(), size: 81 * 1024 * 1024, httpMetadata: {} });
    assert.equal((await postBody(longer.env, { id: 1, forceResync: true })).status, 413);
    assert.equal(kept.lyrics_status, 'done');
    assert.deepEqual(kept.synced_lyrics, TIMED);
    assert.ok(said.some((line) => /track 1 .*400/.test(line)), said.join('\n'));
    // The database's own words are not even in the log
    assert.ok(!said.some((line) => line.includes('internal_name')), said.join('\n'));

    // The database takes nothing: tried twice, not for ever, and the listener is still answered
    const row = baseRow();
    const w = world({ row, gemini: { finishReason: 'RECITATION' }, refuse: (fields) => (fields.lyrics_status === 'processing' ? null : refusal()) });
    assert.deepEqual(await (await post(w.env)).json(), { status: 'failed', text: POEM });
    assert.deepEqual(w.patches.map((p) => p.fields.lyrics_status), ['processing', 'failed', 'none']);
  } finally {
    console.error = quiet;
  }
});

/**
 * A request on its way while Gemini is at it, sent as Cloudflare hands it
 * over: leave() is the listener closing the page, answer() is Gemini done.
 * The clock is the test's own ([t].mock.timers).
 */
async function onItsWay(t, { row, caller, body = { id: 1 }, gemini = {}, gone = false }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer;
  const w = world({ row, caller, gemini: { ...gemini, hold: new Promise((resolve) => { answer = resolve; }) } });
  const page = new AbortController();
  if (gone) page.abort();
  const kept = [];
  const request = new Request('https://x/api/lyrics', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body), signal: page.signal });
  const res = onRequestPost({ env: w.env, request, waitUntil: (work) => kept.push(work) });
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  await settle();
  const asked = () => w.g.calls.filter((c) => c.url.includes(':generateContent')).length;
  assert.equal(asked(), 1);
  assert.equal(row.lyrics_status, 'processing');
  return {
    ...w, res, kept, asked,
    leave: async () => { page.abort(); await settle(); },
    pass: async (ms) => { t.mock.timers.tick(ms); await settle(); },
    answer: async () => { answer(); await settle(); },
  };
}

test('aListenerWhoLeavesStillLeavesTheTrackTimed', async (t) => {
  const row = baseRow();
  const way = await onItsWay(t, { row });
  // Held by the server, not by the page that asked
  assert.equal(way.kept.length, 1);
  await way.leave();
  await way.pass(LEFT_MS - 1000);
  await way.answer();
  await way.kept[0];
  assert.equal(row.lyrics_status, 'done');
  assert.deepEqual(row.synced_lyrics, [{ time: 3, text: 'يا حسين' }]);
  assert.equal(way.asked(), 1);
  // Its copy at Google is deleted as ever
  assert.ok(way.g.calls.some((c) => c.method === 'DELETE'));
});

test('notDoneSoonAfterTheListenerLeftTheTrackIsFree', async (t) => {
  // Cloudflare lets the work go on 30 seconds after the listener left: given back well before
  assert.ok(LEFT_MS >= 15_000 && LEFT_MS <= 25_000, String(LEFT_MS));
  // [gone]: left before the track was even taken
  for (const gone of [false, true]) {
    const row = baseRow();
    const way = await onItsWay(t, { row, gone });
    if (!gone) await way.leave();
    await way.pass(LEFT_MS - 1);
    assert.equal(row.lyrics_status, 'processing');
    await way.pass(1);
    assert.equal(row.lyrics_status, 'none');
    assert.equal(row.synced_lyrics, null);
    await way.kept[0];
    // The next listener has it now: an answer that comes after all changes nothing of theirs
    Object.assign(row, { lyrics_status: 'processing', lyrics_updated_at: 'theirs' });
    await way.answer();
    assert.deepEqual([row.lyrics_status, row.lyrics_updated_at, row.synced_lyrics], ['processing', 'theirs', null]);
    t.mock.timers.reset();
  }
  // Timed again by the admin, who left: still timed, its lines as they were
  const row = timedRow();
  const way = await onItsWay(t, { row, caller: ADMIN, body: { id: 1, forceResync: true } });
  await way.leave();
  await way.pass(LEFT_MS);
  assert.equal(row.lyrics_status, 'done');
  assert.deepEqual(row.synced_lyrics, TIMED);
});

test('aListenerWhoStaysIsWaitedForAsBefore', async (t) => {
  const row = baseRow();
  const way = await onItsWay(t, { row });
  await way.pass(5 * 60 * 1000);
  assert.equal(row.lyrics_status, 'processing');
  await way.answer();
  assert.equal((await (await way.res).json()).status, 'done');
  assert.equal(row.lyrics_status, 'done');
});

test('theSiteIsToldWhenAListenerLeaves', () => {
  // Without it request.signal says nothing (this compatibility_date is before 2026-11-17); before the first table, or it is that table's
  const [top] = read('wrangler.toml').split(/^\[/m);
  assert.match(top, /^compatibility_flags = \["enable_request_signal"\]$/m);
});

test('aRequestThatCannotBeCountedLeavesTheTrackFree', async () => {
  const row = baseRow();
  const w = world({ row });
  w.r2.put = async () => { throw new Error('put: internal error (10001)'); };
  const res = await post(w.env);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { status: 'none', error: 'busy' });
  assert.equal(row.lyrics_status, 'none');
  // Nothing sent uncounted: the day's limit stands
  assert.equal(w.g.calls.length, 0);
});

test('theDailyLimitIsSaid', async () => {
  const w = world({ row: baseRow() });
  for (let i = 0; i < PER_DAY.account; i++) await noteLyricsRequest(w.r2, 'u1', String(i), Date.now() - 1000 - i);
  const res = await post(w.env);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'daily limit reached', limit: 'account' });
  // The admin has none
  const admin = world({ row: baseRow(), caller: { id: 'u1', app_metadata: { role: 'admin' } } });
  for (let i = 0; i < PER_DAY.account; i++) await noteLyricsRequest(admin.r2, 'u1', String(i), Date.now() - 1000 - i);
  assert.equal((await post(admin.env)).status, 200);
});

test('noKeyNoWork', async () => {
  const w = world({ row: baseRow() });
  assert.equal((await post({ ...w.env, GEMINI_API_KEY: '' })).status, 500);
});

// ---------- Where the lines came from, and the admin's timing again ----------

const ADMIN = { id: 'a1', app_metadata: { role: 'admin' } };
const postBody = (env, body, token = 't') =>
  onRequestPost({ env, request: new Request('https://x/api/lyrics', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }) });
const TIMED = [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }];
const timedRow = (source = 'aligned_from_text') => ({ ...baseRow(), lyrics_status: 'done', synced_lyrics: TIMED, lyrics_sync_source: source, lyrics_updated_at: '2026-12-01T00:00:00.000+00:00' });

test('wordsWrittenFromTheAudioBeforeAreSaidToBe', async () => {
  world({ row: timedRow('transcribed') });
  assert.deepEqual(await getLyrics(), { status: 'done', lines: TIMED, source: 'transcribed', text: POEM });
  // Timed before the column was there: not known
  world({ row: { ...timedRow(), lyrics_sync_source: undefined } });
  assert.equal((await getLyrics()).source, null);
});

test('noWordsWrittenNothingIsWrittenFromTheAudio', async () => {
  const row = { ...baseRow(), lyrics: '' };
  const w = world({ row, caller: ADMIN, gemini: { answer: [{ time: '00:03', line: 1 }] } });
  // Not even for the admin, nor when forced: there is nothing to time
  for (const body of [{ id: 1 }, { id: 1, forceResync: true }]) {
    const res = await postBody(w.env, body);
    assert.equal(res.status, 422);
  }
  assert.equal(w.g.calls.length, 0);
  assert.equal(row.lyrics, '');
  assert.equal(row.lyrics_sync_source, undefined);
});

test('onlyTheAdminMayTimeAgain', async () => {
  // A listener asking to force: refused, whatever the page sent
  const row = timedRow();
  const w = world({ row, gemini: { answer: [{ time: '00:05', line: 1 }] } });
  const refused = await postBody(w.env, { id: 1, forceResync: true });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: 'admin only' });
  assert.equal(w.g.calls.length, 0);
  assert.deepEqual(row.synced_lyrics, TIMED);
  // Without force a timed track is said as it is
  assert.deepEqual((await (await postBody(w.env, { id: 1 })).json()).lines, TIMED);
  assert.equal(w.g.calls.length, 0);

  // The admin: timed again from the words written now
  const again = timedRow('transcribed');
  const a = world({ row: again, caller: ADMIN, gemini: { answer: [{ time: '00:05', line: 1 }, { time: '00:11', line: 2 }] } });
  const res = await postBody(a.env, { id: 1, forceResync: true });
  assert.equal(res.status, 200);
  const lines = [{ time: 5, text: 'يا حسين' }, { time: 11, text: 'يا مظلوم' }];
  assert.deepEqual(await res.json(), { status: 'done', lines, source: 'aligned_from_text', text: POEM });
  assert.deepEqual(again.synced_lyrics, lines);
  assert.equal(again.lyrics_sync_source, 'aligned_from_text');
  assert.equal(again.lyrics, POEM);
  // Taken only as it was read
  assert.match(a.patches[0].url, /lyrics_status=eq\.done&lyrics_updated_at=eq\./);
});

test('timingAgainStillOneRequestAtATimeAndAFailureKeepsTheLines', async () => {
  const busy = { ...timedRow(), lyrics_status: 'processing', lyrics_updated_at: new Date().toISOString() };
  const w = world({ row: busy, caller: ADMIN });
  assert.equal((await postBody(w.env, { id: 1, forceResync: true })).status, 202);
  assert.equal(w.g.calls.length, 0);

  // Refused by Gemini, or busy: the lines timed before stay
  for (const gemini of [{ finishReason: 'RECITATION' }, { status: 429 }]) {
    const row = timedRow();
    const a = world({ row, caller: ADMIN, gemini });
    const res = await postBody(a.env, { id: 1, forceResync: true });
    const body = await res.json();
    assert.equal(body.status, 'done');
    assert.deepEqual(body.lines, TIMED);
    assert.ok(body.error);
    assert.equal(row.lyrics_status, 'done');
    assert.deepEqual(row.synced_lyrics, TIMED);
  }
});

test('timedLinesAreCheckedAsTheyAreKept', () => {
  const units = ['يا حسين', 'يا مظلوم'];
  assert.equal(timedLinesOk([{ time: 0, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }, { time: 9, text: 'يا حسين' }], units, 250), true);
  assert.equal(timedLinesOk([], units), false);
  assert.equal(timedLinesOk([{ time: 9, text: 'يا حسين' }, { time: 3, text: 'يا مظلوم' }], units), false, 'times going back');
  assert.equal(timedLinesOk([{ time: 3, text: 'كلمات لم تُكتب' }], units), false, 'a line not written');
  assert.equal(timedLinesOk([{ time: 300, text: 'يا حسين' }], units, 250), false, 'past the end');
  assert.equal(timedLinesOk([{ time: -1, text: 'يا حسين' }], units), false);
  assert.equal(timedLinesOk([{ time: Number.NaN, text: 'يا حسين' }], units), false);
  assert.equal(timedLinesOk([{ time: '3', text: 'يا حسين' }], units), false);
  // The batch script checks the same
  assert.match(read('scripts/batch_lyrics.py'), /def timed_lines_ok\(lines, units, duration=None\)/);
  assert.match(read('scripts/batch_lyrics.py'), /"lyrics_sync_source": "aligned_from_text"/);
  assert.match(read('scripts/batch_lyrics.py'), /--force/);
});

// ---------- Words sent by listeners, and the admin's review ----------

test('sentWordsAreKeptAsPlainText', () => {
  assert.equal(cleanLyricsText('<p><b>يا حسينُ</b>   يا مظلوم</p><p>لبيك<br/>يا حسين</p>'), 'يا حسينُ   يا مظلوم\nلبيك\nيا حسين');
  // An escaped tag is taken away too; what is left is only text
  assert.equal(cleanLyricsText('يا حسين &lt;script&gt;alert(1)&lt;/script&gt;'), 'يا حسين alert(1)');
  assert.equal(cleanLyricsText('<img src=x onerror="alert(1)">يا عباس'), 'يا عباس');
  // Spaces: single, but three or more (between the halves of a verse) stay a break
  assert.equal(cleanLyricsText('  يا  حسين      يا مظلوم  \r\n\r\n\r\n\r\nيا *** عباس\t'), 'يا حسين   يا مظلوم\n\nيا *** عباس');
  assert.deepEqual(lyricUnits(cleanLyricsText('يا  حسين      يا مظلوم')), ['يا حسين', 'يا مظلوم']);
  // Diacritics stay as written; control characters go
  assert.equal(cleanLyricsText('أَنا\u0000 دَوم\u0007'), 'أَنا دَوم');
  assert.equal(cleanLyricsText(42), '');
  assert.equal(textProblem(cleanLyricsText('<b> </b>  ')), 'text too short');
  assert.equal(textProblem('١٢٣٤٥٦٧٨٩٠١٢'), 'text too short', 'no letter at all');
  assert.equal(textProblem('يا حسين يا مظلوم'), null);
  assert.equal(textProblem('ي'.repeat(MAX_TEXT + 1)), 'text too long');
});

test('onlyAWebLinkIsKeptAsTheSource', () => {
  assert.equal(cleanSourceUrl('https://example.com/كلمات?x=1'), 'https://example.com/%D9%83%D9%84%D9%85%D8%A7%D8%AA?x=1');
  assert.equal(cleanSourceUrl('  http://example.com/a  '), 'http://example.com/a');
  for (const none of [undefined, null, '', '   ']) assert.equal(cleanSourceUrl(none), null);
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd',
    'ftp://example.com/a', 'https://exa mple.com', '//example.com/a', 'example.com', 'https://', 42, `https://example.com/${'a'.repeat(1000)}`]) {
    assert.equal(cleanSourceUrl(bad), undefined, String(bad));
  }
});

test('theWebSearchAsksForTheTrackAndTheReciter', () => {
  const url = lyricsSearchUrl('يا  حسين & يا عباس?', 'باسم الكربلائي #1');
  assert.ok(url.startsWith('https://www.google.com/search?q='));
  assert.doesNotMatch(url.split('?q=')[1], /[\s\u0600-\u06FF&#?]/u, 'nothing left unencoded in the query');
  const q = new URL(url).searchParams.get('q');
  assert.equal(q, 'كلمات يا حسين & يا عباس? باسم الكربلائي #1');
  assert.equal(url.split('?q=')[1], encodeURIComponent(q));
  assert.equal(new URL(lyricsSearchUrl('لطمية', '')).searchParams.get('q'), 'كلمات لطمية');
  // The view opens it in a new tab, and shows every word as plain text
  const view = read('src/components/SyncedLyrics.tsx');
  assert.match(view, /href=\{lyricsSearchUrl\(track\.title, track\.artist\)\} target="_blank" rel="noopener noreferrer"/);
  for (const file of ['src/components/SyncedLyrics.tsx', 'src/app/admin/lyrics/page.tsx']) {
    assert.doesNotMatch(read(file), /dangerouslySetInnerHTML/, file);
  }
});

/** Supabase as these functions see it: a track and the sendings, in memory */
function lyricsDb({ caller = { id: 'u1' }, track = { id: 1, status: 'public', user_id: 'u9', title: 'يا حسين', reciter_name: 'باسم', lyrics: 'قديم قديم قديم', lyrics_status: 'done', synced_lyrics: [{ time: 1, text: 'قديم قديم قديم' }], lyrics_updated_at: '2026-12-01T00:00:00Z', lyrics_sync_source: 'transcribed' }, pending = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = decodeURIComponent(String(url));
    const method = init.method || 'GET';
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('/auth/v1/user')) return caller ? Response.json(caller) : new Response('{}', { status: 401 });
    const query = new URL(u).searchParams;
    if (u.includes('/rest/v1/audio_library')) {
      const hit = track && query.get('id') === `eq.${track.id}` ? [track] : [];
      if (method === 'PATCH') {
        const refused = refusedByTheDatabase(JSON.parse(init.body));
        if (refused) return refused;
        hit.forEach((t) => Object.assign(t, JSON.parse(init.body)));
      }
      return Response.json(hit.map((t) => ({ ...t })));
    }
    if (u.includes('/rest/v1/pending_lyrics')) {
      if (method === 'POST') {
        const row = { id: pending.length + 1, status: 'pending', created_at: new Date().toISOString(), reviewed_at: null, reviewed_by: null, ...JSON.parse(init.body) };
        pending.push(row);
        return new Response(null, { status: 201 });
      }
      let rows = pending.filter((p) => (!query.get('id') || query.get('id') === `eq.${p.id}`)
        && (!query.get('status') || query.get('status') === `eq.${p.status}`)
        && (!query.get('submitted_by') || query.get('submitted_by') === `eq.${p.submitted_by}`)
        && (!query.get('created_at') || p.created_at > query.get('created_at').slice(3)));
      if (method === 'PATCH') rows.forEach((p) => Object.assign(p, JSON.parse(init.body)));
      if (query.get('select')?.includes('track:audio_library')) rows = rows.map((p) => ({ ...p, track: { title: track.title, reciter_name: track.reciter_name, lyrics: track.lyrics } }));
      return Response.json(rows.map((p) => ({ ...p })));
    }
    throw new Error(`unexpected ${u}`);
  };
  return { calls, track, pending, env: { SUPABASE_SERVICE_ROLE_KEY: 's' } };
}
const { onRequestPost: submit } = await import('../../functions/api/lyrics-submit.js');
const review = await import('../../functions/api/lyrics-review.js');
const send = (env, body, token = 't') =>
  submit({ env, request: new Request('https://x/api/lyrics-submit', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }) });
const SENT = 'يا حسين يا مظلوم\nلبيك يا حسين';

test('aListenersWordsWaitForTheAdmin', async () => {
  const d = lyricsDb();
  const res = await send(d.env, { trackId: 1, lyricsText: `<b>${SENT}</b>`, sourceUrl: 'https://example.com/poem' });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { status: 'pending' });
  assert.equal(d.pending.length, 1);
  assert.deepEqual(
    { track_id: d.pending[0].track_id, submitted_by: d.pending[0].submitted_by, lyrics_text: d.pending[0].lyrics_text, source_url: d.pending[0].source_url },
    { track_id: 1, submitted_by: 'u1', lyrics_text: SENT, source_url: 'https://example.com/poem' },
  );
  // The track is untouched until the admin approves
  assert.equal(d.track.lyrics, 'قديم قديم قديم');
  assert.equal(d.calls.some((c) => c.url.includes('audio_library') && c.method === 'PATCH'), false);
});

test('theAdminsWordsAreKeptAtOnceAndTimedAgain', async () => {
  const d = lyricsDb({ caller: ADMIN });
  const res = await send(d.env, { trackId: 1, lyricsText: SENT });
  assert.deepEqual(await res.json(), { status: 'applied' });
  assert.equal(d.track.lyrics, SENT);
  assert.equal(d.track.lyrics_status, 'none');
  assert.equal(d.track.synced_lyrics, null);
  assert.equal(d.track.lyrics_sync_source, null);
  assert.equal(d.pending.length, 0);
});

test('sendingWordsIsForRealAccountsWithinBounds', async () => {
  assert.equal((await send(lyricsDb({ caller: null }).env, { trackId: 1, lyricsText: SENT }, '')).status, 401);
  assert.equal((await send(lyricsDb({ caller: { id: 'g', is_anonymous: true } }).env, { trackId: 1, lyricsText: SENT })).status, 403);
  assert.equal((await send(lyricsDb().env, { trackId: 'x', lyricsText: SENT })).status, 400);
  for (const [body, error] of [
    [{ trackId: 1, lyricsText: '<i>قصير</i>' }, 'text too short'],
    [{ trackId: 1, lyricsText: 'ي'.repeat(MAX_TEXT + 5) }, 'text too long'],
    [{ trackId: 1, lyricsText: SENT, sourceUrl: 'javascript:alert(1)' }, 'bad source url'],
  ]) {
    const d = lyricsDb();
    const res = await send(d.env, body);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error });
    assert.equal(d.pending.length, 0);
  }
  // Not public: as if it were not there
  const hidden = lyricsDb({ track: { id: 1, status: 'pending', user_id: 'u9' } });
  assert.equal((await send(hidden.env, { trackId: 1, lyricsText: SENT })).status, 404);
  // So many a day
  const pending = Array.from({ length: SUBMITS_PER_DAY }, (_, i) => ({ id: i + 1, submitted_by: 'u1', status: 'pending', created_at: new Date(Date.now() - 1000 * (i + 1)).toISOString() }));
  const full = lyricsDb({ pending });
  const res = await send(full.env, { trackId: 1, lyricsText: SENT });
  assert.equal(res.status, 429);
  assert.equal(full.pending.length, SUBMITS_PER_DAY);
  // A day later they may send again
  const old = lyricsDb({ pending: pending.map((p) => ({ ...p, created_at: '2020-01-01T00:00:00Z' })) });
  assert.equal((await send(old.env, { trackId: 1, lyricsText: SENT })).status, 201);
});

const reviewGet = (env, token = 't') => review.onRequestGet({ env, request: new Request('https://x/api/lyrics-review', { headers: token ? { authorization: `Bearer ${token}` } : {} }) });
const reviewPost = (env, body, token = 't') =>
  review.onRequestPost({ env, request: new Request('https://x/api/lyrics-review', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }) });
const waiting = () => [{ id: 7, track_id: 1, submitted_by: 'u1', lyrics_text: SENT, source_url: 'https://example.com/poem', status: 'pending', created_at: '2026-12-10T00:00:00Z' }];

test('onlyTheAdminReviews', async () => {
  for (const [caller, status] of [[null, 401], [{ id: 'u1' }, 403], [{ id: 'g', is_anonymous: true }, 403]]) {
    const d = lyricsDb({ caller, pending: waiting() });
    assert.equal((await reviewGet(d.env, caller ? 't' : '')).status, status);
    assert.equal((await reviewPost(d.env, { id: 7, action: 'approve' }, caller ? 't' : '')).status, status);
    assert.equal(d.pending[0].status, 'pending');
    assert.equal(d.track.lyrics, 'قديم قديم قديم');
  }
});

test('theAdminSeesWhatWaitsBesideTheWordsNow', async () => {
  const d = lyricsDb({ caller: ADMIN, pending: [...waiting(), { ...waiting()[0], id: 8, status: 'rejected' }] });
  const res = await reviewGet(d.env);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), {
    items: [{ id: 7, trackId: 1, title: 'يا حسين', reciter: 'باسم', currentLyrics: 'قديم قديم قديم', lyricsText: SENT, sourceUrl: 'https://example.com/poem', createdAt: '2026-12-10T00:00:00Z' }],
  });
});

test('approvedWordsBecomeTheTracksAndAreTimedAgain', async () => {
  const d = lyricsDb({ caller: ADMIN, pending: waiting() });
  const edited = 'يا حسين يا مظلوم\n<b>لبيك</b> يا  حسين';
  const res = await reviewPost(d.env, { id: 7, action: 'approve', editedText: edited });
  assert.deepEqual(await res.json(), { status: 'approved', trackId: 1 });
  // The words as the admin edited them, as plain text; what was timed from the old ones put away
  assert.equal(d.track.lyrics, 'يا حسين يا مظلوم\nلبيك يا حسين');
  assert.equal(d.track.lyrics_status, 'none');
  assert.equal(d.track.synced_lyrics, null);
  assert.equal(d.track.lyrics_updated_at, null);
  assert.equal(d.track.lyrics_sync_source, null);
  assert.equal(d.pending[0].status, 'approved');
  assert.equal(d.pending[0].reviewed_by, 'a1');
  assert.ok(d.pending[0].reviewed_at);
  // Reviewed once only
  const again = await reviewPost(d.env, { id: 7, action: 'reject' });
  assert.equal(again.status, 409);
  assert.equal(d.pending[0].status, 'approved');

  // Without an edit: the words as sent
  const plain = lyricsDb({ caller: ADMIN, pending: waiting() });
  await reviewPost(plain.env, { id: 7, action: 'approve' });
  assert.equal(plain.track.lyrics, SENT);
});

test('rejectedWordsLeaveTheTrackAsItWas', async () => {
  const d = lyricsDb({ caller: ADMIN, pending: waiting() });
  assert.deepEqual(await (await reviewPost(d.env, { id: 7, action: 'reject' })).json(), { status: 'rejected' });
  assert.equal(d.pending[0].status, 'rejected');
  assert.equal(d.pending[0].reviewed_by, 'a1');
  assert.equal(d.track.lyrics, 'قديم قديم قديم');
  assert.equal(d.track.lyrics_status, 'done');
  assert.equal((await reviewPost(d.env, { id: 99, action: 'reject' })).status, 404);
  assert.equal((await reviewPost(d.env, { id: 7, action: 'delete' })).status, 400);
  // Edited down to nothing: not approved
  const e = lyricsDb({ caller: ADMIN, pending: waiting() });
  assert.equal((await reviewPost(e.env, { id: 7, action: 'approve', editedText: '<b></b>' })).status, 400);
  assert.equal(e.pending[0].status, 'pending');
});

test('theTablesRulesAreInTheMigration', () => {
  const sql = read('supabase/migrations/add_pending_lyrics_and_sync_mode.sql');
  assert.match(sql, /add column if not exists lyrics_sync_source text default null/);
  assert.match(sql, /lyrics_sync_source in \('aligned_from_text', 'transcribed'\)/);
  assert.match(sql, /create table if not exists public\.pending_lyrics/);
  assert.match(sql, /alter table public\.pending_lyrics enable row level security/);
  assert.match(sql, /revoke all on public\.pending_lyrics from anon/);
  assert.match(sql, /on public\.pending_lyrics \(status, created_at\)/);
  assert.match(sql, /on public\.pending_lyrics \(track_id\)/);
  // Each listener adds and reads only their own; changes are the admin's
  assert.match(sql, /for insert to authenticated[\s\S]*?submitted_by = auth\.uid\(\)[\s\S]*?is_anonymous[\s\S]*?< 10/);
  assert.match(sql, /pending_lyrics_select_own[\s\S]*?using \(submitted_by = auth\.uid\(\)\)/);
  assert.match(sql, /for update to authenticated\s+using \(coalesce\(auth\.jwt\(\) -> 'app_metadata' ->> 'role', ''\) = 'admin'\)/);
  assert.equal(SUBMITS_PER_DAY, 10);
  // The old migration stays
  assert.match(read('supabase/migrations/add_synced_lyrics.sql'), /add column if not exists synced_lyrics/);
});
