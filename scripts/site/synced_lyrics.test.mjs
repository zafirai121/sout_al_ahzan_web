import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PER_DAY, PROMPT, UNIT_BREAKS, LyricsError, alignLyrics, audioMime, audioSource, cleanLines, durationSeconds,
  generateRequest, linesMatch, lyricUnits, noteLyricsRequest, overLyricsLimit, parseClock, promptFor, textKey, tooLong,
} from '../../cloudflare/lyrics.js';
import { activeLine } from '../../src/lib/synced_lyrics.ts';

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

// Gemini answered here: the steps it is asked, in order
function fakeGemini({ answer, status = 200, state = 'ACTIVE', finishReason = 'STOP' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    const u = String(url);
    if (u.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=1' } });
    if (u.includes('upload_id=1')) return Response.json({ file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'audio/mpeg', state } });
    if (u.endsWith('/v1beta/files/abc') && init.method === 'DELETE') return new Response('{}');
    if (u.endsWith('/v1beta/files/abc')) return Response.json({ state: 'ACTIVE' });
    if (u.includes(':generateContent')) {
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

function world({ row, caller = { id: 'u1' }, gemini = {} }) {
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
const { onRequestGet, onRequestPost } = await import('../../functions/api/lyrics.js');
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
  assert.deepEqual(await res.json(), { status: 'done', lines });
  assert.equal(row.lyrics_status, 'done');
  assert.deepEqual(row.synced_lyrics, lines);
  // The written words are never touched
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
  assert.deepEqual(await got.json(), { status: 'done', lines });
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
  assert.deepEqual(await (await post(w.env)).json(), { status: 'done', lines: [{ time: 4, text: 'يا عباس' }] });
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
  assert.deepEqual(refused.synced_lyrics, { failed: textKey(['يا حسين', 'يا مظلوم']) });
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
