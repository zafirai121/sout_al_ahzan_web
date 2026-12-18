// Phase 1 of searching by a line of a poem: what Gemini is asked
// (cloudflare/transcribe.js), the admin's endpoint
// (functions/api/admin/transcribe-pilot.js) and the numbers worked out from
// its answers (cloudflare/transcribe_pilot.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_MODELS, SEARCH_PROMPT, heardLines, searchText, transcribeRequest } from '../../cloudflare/transcribe.js';
import { measureModel, trackFound, writtenQueries } from '../../cloudflare/transcribe_pilot.js';

// ---------- What Gemini is asked ----------
test('askedForEachVerseOnceWithoutHarakatOrTimes', () => {
  assert.match(SEARCH_PROMPT, /Each distinct verse or phrase once only/);
  assert.match(SEARCH_PROMPT, /Never repeat the opening refrain/);
  assert.match(SEARCH_PROMPT, /No diacritics/);
  assert.match(SEARCH_PROMPT, /No timestamps/);
  assert.match(SEARCH_PROMPT, /Never guess, complete or invent/);
  const req = transcribeRequest('gemini-3.5-flash-lite', 'https://g/files/abc', 'audio/mpeg');
  assert.deepEqual(req.contents[0].parts[0], { fileData: { mimeType: 'audio/mpeg', fileUri: 'https://g/files/abc' } });
  assert.equal(req.contents[0].parts[1].text, SEARCH_PROMPT);
  assert.equal(req.generationConfig.responseMimeType, 'application/json');
  assert.equal(req.generationConfig.responseSchema.properties.lines.type, 'ARRAY');
  assert.equal(req.generationConfig.temperature, 0);
  assert.equal(transcribeRequest('gemini-3.5-flash', 'u', 'audio/mpeg', 'LOW').generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.deepEqual(SEARCH_MODELS, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
});

test('eachLineKeptOnceWithoutHarakat', () => {
  const lines = heardLines({
    lines: ['يَا حُسَيْن يا مظلوم', 'يا حسين يا مظلوم', 'يا حسين  يا مظلومـــ', '  ', '...', 42, 'انه دوم بخير', 'إنه دوم بخير', 'كأن الطير فوگ الراس'],
  });
  // The chorus sung again (in any spelling) once; the letters as heard
  assert.deepEqual(lines, ['يا حسين يا مظلوم', 'انه دوم بخير', 'كأن الطير فوگ الراس']);
  assert.deepEqual(heardLines(null), []);
  assert.deepEqual(heardLines({ lines: 'نص' }), []);
  // A very long line cut between words
  const long = heardLines({ lines: [`${'كلمة '.repeat(100)}`] })[0];
  assert.ok(long.length <= 300 && !long.endsWith(' ') && long.endsWith('كلمة'));
  assert.equal(searchText(['كأن الطير فوگ الراس', 'مثلٌ للهيبة']), 'كان الطير فوك الراس\nمثل للهيبه');
});

// ---------- The numbers ----------
const POEM = 'كلمات: المبدع السيد\nكأن الطير فوگ الراس من هيبته\nمثل للهيبة والسطوة كله\nانه دوم بخير وانت بخير ويانه\nحسين';

test('theWrittenLinesASearchWouldTry', () => {
  // The credit line is not sung; a line of one word is not a search
  assert.deepEqual(writtenQueries(POEM), ['كأن الطير فوگ الراس من هيبته', 'مثل للهيبة والسطوة كله', 'انه دوم بخير وانت بخير ويانه']);
  assert.deepEqual(writtenQueries(''), []);
});

test('theNumbersFromTheAnswers', () => {
  const tracks = [
    { id: 1, seconds: 120, lyrics: POEM },
    { id: 2, seconds: 60 },
    { id: 3, seconds: 60 },
  ];
  const heard = {
    // Two of the three written lines heard, and one line made up
    1: { lines: ['كان الطير فوك الراس من هيبته', 'انه دوم بخير وانت بخير ويانه', 'يا ناس يا عالم ويلي'], ms: 30000, usage: { promptTokenCount: 3840, candidatesTokenCount: 200 } },
    2: { lines: ['يا زهراء يا مظلومة الدار', 'كأن الطير فوگ الراس'], ms: 10000, usage: { promptTokenCount: 1920, candidatesTokenCount: 100 } },
    3: { lines: ['لبيك يا حسين'], ms: 20000 },
  };
  const other = { 1: { lines: ['كأن الطير فوگ الراس من هيبته'] } };
  const m = measureModel({ tracks, heard, other, library: { tracks: 1000, minutes: 12000 } });
  assert.equal(m.tracks, 3);
  assert.equal(m.writtenTracks, 1);
  assert.equal(m.whole.queries, 3);
  assert.equal(m.whole.found, 2 / 3);
  // Track 2 has the first line's opening too: a wrong match, so track 1 is not alone first there
  assert.ok(m.whole.wrongPerQuery > 0);
  assert.equal(m.whole.wrongShare, m.whole.wrongPerQuery / 2);
  // Four words typed from the lines longer than four (a line of four is typed whole already)
  assert.equal(m.short.queries, 2);
  assert.equal(m.short.found, 1);
  assert.equal(m.whole.first, 2 / 3);
  // Of the three lines heard on track 1, two are in the poem
  assert.equal(m.heard.lines, 3);
  assert.equal(m.heard.inPoem, 2 / 3);
  assert.equal(m.agree.tracks, 1);
  assert.equal(m.agree.share, 1 / 3);
  // Space: normalized text by minute of audio, for the whole library
  const bytes = ['كان الطير فوك الراس من هيبته\nانه دوم بخير وانت بخير ويانه\nيا ناس يا عالم ويلي', 'يا زهرا يا مظلومه الدار\nكان الطير فوك الراس', 'لبيك يا حسين']
    .reduce((n, t) => n + new TextEncoder().encode(t).length, 0);
  assert.equal(m.size.textBytes, bytes);
  assert.equal(m.size.perMinute, bytes / 4);
  assert.equal(m.size.libraryText, (bytes / 4) * 12000);
  assert.deepEqual(m.size.libraryIndex, [m.size.libraryText, m.size.libraryText * 3]);
  assert.equal(m.tokens.promptPerMinute, (3840 + 1920) / 3);
  assert.equal(m.tokens.outputPerTrack, 150);
  assert.equal(m.secondsPerTrack, 20);
  assert.equal(trackFound(tracks[0], heard[1].lines), 2 / 3);
  assert.equal(trackFound(tracks[1], heard[2].lines), null);
});

test('nothingHeardYetNoNumbers', () => {
  const m = measureModel({ tracks: [{ id: 1, seconds: 60, lyrics: POEM }], heard: {}, library: { tracks: 10, minutes: 100 } });
  assert.equal(m.tracks, 0);
  assert.equal(m.whole.found, null);
  assert.equal(m.size.libraryText, null);
});

// ---------- The endpoint, with Supabase, the bucket and Gemini answered here ----------
globalThis.FixedLengthStream = class {
  constructor() {
    const t = new TransformStream();
    this.readable = t.readable;
    this.writable = t.writable;
  }
};

const ADMIN = { id: 'a1', app_metadata: { role: 'admin' } };
const ROWS = [
  { id: 5, title: 'مكتوبة', reciter_name: 'ر١', duration: '4:00', lyrics: POEM, listen_count: 3 },
  ...Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, title: `مقطع ${i}`, reciter_name: 'ر٢', duration: i === 0 ? '45:00' : i === 1 ? '' : '10:00', lyrics: null, listen_count: 1000 - i })),
];

function world({ caller = ADMIN, generate = { status: 200, lines: ['يا حسين يا مظلوم', 'يا حسين يا مظلوم', 'انه دوم بخير'] } } = {}) {
  const writes = [];
  const r2 = {
    get: async (key) => (key === 'user_uploads/u1/a.mp3' ? { body: new Blob(['bytes']).stream(), size: 5, httpMetadata: { contentType: 'audio/mpeg' } } : null),
    put: async (key) => writes.push(`r2 put ${key}`),
    delete: async (key) => writes.push(`r2 delete ${key}`),
  };
  const gemini = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = decodeURIComponent(String(url));
    if (u.includes('/auth/v1/user')) return caller ? Response.json(caller) : new Response('{}', { status: 401 });
    if (u.includes('generativelanguage')) {
      gemini.push({ url: u, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
      if (u.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=1' } });
      if (u.includes('upload_id=1')) return Response.json({ file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'audio/mpeg', state: 'ACTIVE' } });
      if (u.endsWith('/v1beta/files/abc')) return new Response('{}');
      if (u.includes(':generateContent')) {
        if (generate.status !== 200) return new Response('{"error":{"message":"quota"}}', { status: generate.status });
        return Response.json({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ lines: generate.lines }) }] } }],
          usageMetadata: { promptTokenCount: 7680, candidatesTokenCount: 90, totalTokenCount: 7770, extra: 'x' },
        });
      }
    }
    if (u.includes('/rest/v1/')) {
      if ((init.method || 'GET') !== 'GET') writes.push(`db ${init.method} ${u}`);
      if (u.includes('audio_library?id=eq.')) return Response.json(u.includes('id=eq.404') ? [] : [{ file_url: 'https://soutalahzan.com/user_uploads/u1/a.mp3', duration: '4:00' }]);
      if (u.includes('lyrics=not.is.null')) return Response.json(ROWS.filter((r) => r.lyrics));
      if (u.includes('or=(lyrics.is.null')) return Response.json(ROWS.filter((r) => !r.lyrics));
      if (u.includes('select=duration')) return Response.json(u.includes('offset=0') ? ROWS.map((r) => ({ duration: r.duration })) : []);
    }
    throw new Error(`unexpected ${u}`);
  };
  return { writes, gemini, env: { R2: r2, SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k' } };
}

const pilot = await import('../../functions/api/admin/transcribe-pilot.js');
const post = (env, body, token = 't') => pilot.onRequestPost({
  env,
  waitUntil: () => {},
  request: new Request('https://x/api/admin/transcribe-pilot', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }),
});
const get = (env, token = 't') => pilot.onRequestGet({ env, request: new Request('https://x/api/admin/transcribe-pilot', { headers: token ? { authorization: `Bearer ${token}` } : {} }) });
const lastLine = async (res) => JSON.parse((await res.text()).split('\n').filter(Boolean).pop());

test('theAdminsOnlyAsTheServerKnowsTheCaller', async () => {
  const w = world({ caller: null });
  assert.equal((await post(w.env, { id: 1, model: 'gemini-3.5-flash-lite' }, '')).status, 401);
  assert.equal((await get(w.env, '')).status, 401);
  // A signed-in listener, however the page was reached
  const listener = world({ caller: { id: 'u1', app_metadata: {} } });
  assert.equal((await post(listener.env, { id: 1, model: 'gemini-3.5-flash-lite' })).status, 403);
  assert.equal((await get(listener.env)).status, 403);
  assert.equal(listener.gemini.length, 0);
  // A role the listener set on themselves is not the admin's (user_metadata)
  const claims = world({ caller: { id: 'u1', user_metadata: { role: 'admin' } } });
  assert.equal((await post(claims.env, { id: 1, model: 'gemini-3.5-flash-lite' })).status, 403);
});

test('onlyItsModelsAndARealTrack', async () => {
  const w = world();
  assert.equal((await post(w.env, { id: 1, model: 'gemini-9-ultra' })).status, 400);
  assert.equal((await post(w.env, { id: 'x', model: 'gemini-3.5-flash' })).status, 400);
  assert.equal((await post(w.env, { id: 404, model: 'gemini-3.5-flash' })).status, 404);
  assert.equal(w.gemini.length, 0);
});

test('theTracksTriedAndTheLibrarysSize', async () => {
  const w = world();
  const body = await (await get(w.env)).json();
  assert.deepEqual(body.models, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
  // The written ones with their words, then the 20 most heard of a usual length (not 45 minutes, not unknown)
  assert.equal(body.tracks.length, 21);
  assert.deepEqual(body.tracks[0], { id: 5, title: 'مكتوبة', reciter: 'ر١', seconds: 240, lyrics: POEM });
  assert.deepEqual(body.tracks.slice(1).map((t) => t.id), Array.from({ length: 20 }, (_, i) => 102 + i));
  assert.ok(body.tracks.slice(1).every((t) => !('lyrics' in t)));
  assert.deepEqual(body.library, { tracks: 31, minutes: 4 + 45 + 28 * 10 });
  assert.deepEqual(w.writes, []);
});

test('oneTrackHeardOnceItsLinesAnsweredNothingKept', async () => {
  const w = world();
  const res = await post(w.env, { id: 7, model: 'gemini-3.5-flash-lite' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const said = await lastLine(res);
  assert.equal(said.id, 7);
  assert.equal(said.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(said.lines, ['يا حسين يا مظلوم', 'انه دوم بخير']);
  assert.deepEqual(said.usage, { promptTokenCount: 7680, candidatesTokenCount: 90, totalTokenCount: 7770 });
  assert.ok(Number.isFinite(said.ms));
  // Asked with the search prompt, of the model chosen; the file deleted from Google after
  const ask = w.gemini.find((c) => c.url.includes(':generateContent'));
  assert.match(ask.url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(JSON.parse(ask.body).contents[0].parts[1].text, SEARCH_PROMPT);
  assert.ok(w.gemini.some((c) => c.method === 'DELETE'));
  // Nothing written: not the database, not the (public) bucket
  assert.deepEqual(w.writes, []);
});

test('quotaSpentIsSaidSo', async () => {
  const w = world({ generate: { status: 429 } });
  console.error = () => {};
  const said = await lastLine(await post(w.env, { id: 7, model: 'gemini-3.5-flash' }));
  assert.equal(said.error, 'quota');
  assert.ok(!('lines' in said));
  assert.ok(!JSON.stringify(said).includes('"k"'));
  const busy = world({ generate: { status: 503 } });
  assert.equal((await lastLine(await post(busy.env, { id: 7, model: 'gemini-3.5-flash' }))).error, 'busy');
  const refused = world({ generate: { status: 400 } });
  assert.equal((await lastLine(await post(refused.env, { id: 7, model: 'gemini-3.5-flash' }))).error, 'failed');
});
