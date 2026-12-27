// The studio's queue for Gemini: the admin sends a track and goes on to the
// next; this repository's workflow times the waiting ones in the background
// (cloudflare/lyrics_queue.js, functions/api/lyrics-queue.js,
// functions/api/lyrics-queue-run.js, .github/workflows/lyrics-queue.yml).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { QUEUE_PREFIX, QUEUE_TRIES, readQueue, putEntry } from '../../cloudflare/lyrics_queue.js';
import { refusedByTheDatabase } from './fakes.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

console.error = () => {};
globalThis.FixedLengthStream = class {
  constructor() {
    const t = new TransformStream();
    this.readable = t.readable;
    this.writable = t.writable;
  }
};

// ---------- The bucket, Supabase, Gemini and GitHub, answered here ----------

/** An R2 bucket as the queue uses it: empty keys with custom metadata */
function bucket() {
  const keys = new Map();
  const objectOf = (key, withMeta = true) => {
    const kept = keys.get(key);
    return { key, size: 0, uploaded: kept.uploaded, ...(withMeta ? { customMetadata: { ...kept.customMetadata } } : {}) };
  };
  return {
    keys,
    put: async (key, _body, opts = {}) => void keys.set(key, { customMetadata: { ...(opts.customMetadata || {}) }, uploaded: new Date() }),
    head: async (key) => (keys.has(key) ? objectOf(key) : null),
    delete: async (key) => void keys.delete(key),
    list: async ({ prefix = '', limit = 1000, cursor, include = [] } = {}) => {
      const all = [...keys.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = Number(cursor || 0);
      const page = all.slice(from, from + limit);
      return {
        objects: page.map((k) => objectOf(k, include.includes('customMetadata'))),
        truncated: from + limit < all.length,
        cursor: String(from + limit),
      };
    },
    get: async (key) => (key.startsWith('user_uploads/') ? { body: new Blob(['bytes']).stream(), size: 5, httpMetadata: { contentType: 'audio/mpeg' } } : null),
  };
}

let geminiHold = null; // a promise the next answer waits on, when set
function fakeGemini({ answer, status = 200, noUpload = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET' });
    if (u.endsWith('/upload/v1beta/files')) return new Response('{}', { headers: noUpload ? {} : { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=1' } });
    if (u.includes('upload_id=1')) return Response.json({ file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'audio/mpeg', state: 'ACTIVE' } });
    if (u.endsWith('/v1beta/files/abc')) return new Response('{}');
    if (u.includes(':generateContent')) {
      if (geminiHold) await geminiHold;
      if (status !== 200) return new Response('{}', { status });
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer ?? [{ time: '00:03', line: 1 }, { time: '00:09', line: 2 }]) }] } }] });
    }
    throw new Error(`unexpected ${u}`);
  };
  return { calls, fetchImpl };
}

// GitHub's signing key, made here: tokens signed with it pass as GitHub's
const ISSUER = 'https://token.actions.githubusercontent.com';
const github = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const stranger = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwks = { keys: [{ ...(await crypto.subtle.exportKey('jwk', github.publicKey)), kid: 'gh1', alg: 'RS256', use: 'sig' }] };
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function tokenFor(claims = {}, key = github.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: ISSUER,
    aud: 'soutalahzan-lyrics-queue',
    repository: 'zafirai121/sout_al_ahzan_web',
    ref: 'refs/heads/main',
    workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/lyrics-queue.yml@refs/heads/main',
    iat: now,
    nbf: now,
    exp: now + 300,
    ...claims,
  };
  const head = b64url(JSON.stringify({ alg: 'RS256', kid: 'gh1', typ: 'JWT' }));
  const payload = b64url(JSON.stringify(body));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${payload}`));
  return `${head}.${payload}.${b64url(new Uint8Array(signature))}`;
}

const POEM = 'يا حسين\nيا مظلوم';
const trackRow = (extra = {}) => ({
  id: 1, status: 'public', user_id: 'u9', file_url: 'https://soutalahzan.com/user_uploads/u1/a.mp3', duration: '33:15',
  lyrics: POEM, lyrics_status: 'none', synced_lyrics: null, lyrics_updated_at: null, lyrics_sync_source: null, ...extra,
});
const ADMIN = { id: 'a1', app_metadata: { role: 'admin' } };

function world({ rows = { 1: trackRow() }, caller = ADMIN, gemini = {} } = {}) {
  const r2 = bucket();
  const g = fakeGemini(gemini);
  const patches = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = decodeURIComponent(String(url));
    if (u === `${ISSUER}/.well-known/jwks`) return Response.json(jwks);
    if (u.includes('/auth/v1/user')) return caller ? Response.json(caller) : new Response('{}', { status: 401 });
    if (u.includes('generativelanguage')) return g.fetchImpl(url, init);
    if (u.includes('/rest/v1/audio_library')) {
      const row = rows[/id=eq\.(\d+)/.exec(u)?.[1]];
      if (init.method === 'PATCH') {
        const fields = JSON.parse(init.body);
        patches.push({ url: u, fields });
        const refused = refusedByTheDatabase(fields);
        if (refused) return refused;
        const status = /lyrics_status=eq\.(\w+)/.exec(u)?.[1];
        const at = /lyrics_updated_at=eq\.([^&]+)/.exec(u)?.[1];
        const match = !!row && (!status || row.lyrics_status === status)
          && (!at || row.lyrics_updated_at === at)
          && (!u.includes('lyrics_updated_at=is.null') || row.lyrics_updated_at == null);
        if (match) Object.assign(row, fields);
        return Response.json(match ? [{ id: row.id }] : []);
      }
      return Response.json(row ? [{ ...row }] : []);
    }
    throw new Error(`unexpected ${u}`);
  };
  return { r2, g, rows, patches, env: { R2: r2, SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k' } };
}

const queueApi = await import('../../functions/api/lyrics-queue.js');
const run = await import('../../functions/api/lyrics-queue-run.js');
const timing = await import('../../functions/api/lyrics-timing.js');

const ask = (env, method, { body, query = '', token = 't' } = {}) => {
  const request = new Request(`https://x/api/lyrics-queue${query}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(body && method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
  const handler = { GET: queueApi.onRequestGet, POST: queueApi.onRequestPost, DELETE: queueApi.onRequestDelete }[method];
  return handler({ request, env });
};
const send = (env, id = 1, text = POEM, opts = {}) => ask(env, 'POST', { body: { id, text }, ...opts });

/** The workflow's call: the streamed lines, as they came, and the last as JSON */
async function runAsWorkflow(env, token) {
  const waits = [];
  const res = await run.onRequestPost({
    env,
    request: new Request('https://x/api/lyrics-queue-run', { method: 'POST', headers: token === null ? {} : { authorization: `Bearer ${token ?? (await tokenFor())}` } }),
    waitUntil: (p) => waits.push(p),
  });
  const text = await res.text();
  await Promise.all(waits);
  const lines = text.split('\n').filter((l) => l.trim());
  return { res, text, last: lines.length ? JSON.parse(lines.at(-1)) : null };
}

// ---------- The admin sends ----------

test('theAdminSendsATrackAndGoesOnWhileItWaits', async () => {
  const timed = [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }];
  const w = world({ rows: { 1: trackRow({ lyrics_status: 'done', synced_lyrics: timed, lyrics_sync_source: 'manual', lyrics_updated_at: '2026-12-01T00:00:00.000+00:00' }) } });
  // The same words: the lines there stay until Gemini's come
  const res = await send(w.env);
  assert.equal(res.status, 200);
  const { status, at } = await res.json();
  assert.equal(status, 'queued');
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.equal(w.patches.length, 0);
  assert.deepEqual(w.rows[1].synced_lyrics, timed);
  assert.deepEqual(w.r2.keys.get(`${QUEUE_PREFIX}1`).customMetadata, { state: 'waiting', at, tries: '0' });
  // Nothing is timed while the admin waits: no Gemini at all on sending
  assert.equal(w.g.calls.length, 0);

  // Listed for the admin, without the server's own counting
  const listed = await ask(w.env, 'GET');
  assert.equal(listed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await listed.json(), { tracks: [{ id: '1', state: 'waiting', at }] });

  // Sent again while waiting: it keeps its place
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await (await send(w.env)).json()).at, at);
});

test('newWordsBecomeTheTracksWordsWhenSent', async () => {
  const w = world({ rows: { 1: trackRow({ lyrics: 'يا حسين\nيا عباس', lyrics_status: 'done', synced_lyrics: [{ time: 3, text: 'يا حسين' }] }) } });
  assert.equal((await send(w.env, 1, '  يا حسين\r\nيا مظلوم  ')).status, 200);
  assert.deepEqual(w.patches.map((p) => p.fields), [{ lyrics: POEM, synced_lyrics: null, lyrics_status: 'none', lyrics_updated_at: null, lyrics_sync_source: null }]);
  assert.equal(w.rows[1].lyrics, POEM);
});

test('onlyTheAdminMayUseTheQueue', async () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal((await ask(world({ caller: null }).env, method, { body: { id: 1, text: POEM }, query: '?id=1', token: '' })).status, 401, method);
    assert.equal((await ask(world({ caller: { id: 'u1' } }).env, method, { body: { id: 1, text: POEM }, query: '?id=1' })).status, 403, method);
  }
  const w = world();
  assert.equal((await send(w.env, 'abc')).status, 400);
  assert.deepEqual(await (await send(w.env, 1, 'قصير')).json(), { error: 'text too short' });
  assert.equal((await send(w.env, 7)).status, 404);
  // Up to an hour, as when the admin times one by hand
  assert.equal((await send(world({ rows: { 1: trackRow({ duration: '61:00' }) } }).env)).status, 413);
  assert.equal((await send(world({ rows: { 1: trackRow({ duration: '59:59' }) } }).env)).status, 200);
  assert.equal(w.r2.keys.size, 0);
  // Without Gemini's key or the bucket, nothing is sent that could never be timed
  const bare = world();
  assert.equal((await send({ ...bare.env, GEMINI_API_KEY: undefined })).status, 500);
  assert.equal((await send({ ...bare.env, R2: undefined })).status, 500);
});

test('takenOffWhenLookedOverOrSentByMistake', async () => {
  const w = world();
  await send(w.env);
  const res = await ask(w.env, 'DELETE', { query: '?id=1' });
  assert.deepEqual(await res.json(), { status: 'removed' });
  assert.equal(w.r2.keys.size, 0);
  assert.equal((await ask(w.env, 'DELETE', { query: '?id=x' })).status, 400);
  // Not there: nothing to take off, said the same
  assert.equal((await ask(w.env, 'DELETE', { query: '?id=9' })).status, 200);
});

test('theQueueIsReadTheFirstSentFirstPageAfterPage', async () => {
  const r2 = bucket();
  for (let i = 1; i <= 1205; i++) await putEntry(r2, { id: String(i), state: 'waiting', at: new Date(Date.UTC(2026, 11, 1) + (1300 - i) * 1000).toISOString() });
  const queue = await readQueue(r2);
  assert.equal(queue.length, 1205);
  assert.equal(queue[0].id, '1205');
  assert.equal(queue.at(-1).id, '1');
  assert.ok(queue.every((e) => e.state === 'waiting' && e.tries === 0));
});

// ---------- The workflow times ----------

test('theWorkflowTimesTheFirstSentAndSaysHowItWent', async () => {
  const w = world({ rows: { 1: trackRow(), 2: trackRow({ id: 2 }) } });
  await send(w.env, 2);
  await new Promise((r) => setTimeout(r, 5));
  await send(w.env, 1);

  const first = await runAsWorkflow(w.env);
  assert.equal(first.res.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
  assert.equal(first.res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(first.last, { id: '2', state: 'done', lines: 2, next: true, waiting: 1 });
  assert.equal(w.rows[2].lyrics_status, 'done');
  assert.equal(w.rows[2].lyrics_sync_source, 'aligned_from_text');
  assert.deepEqual(w.rows[2].synced_lyrics, [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }]);
  // Ready for the admin to look over, in its place
  const meta = w.r2.keys.get(`${QUEUE_PREFIX}2`).customMetadata;
  assert.equal(meta.state, 'done');
  assert.equal(meta.lines, '2');
  // The admin's own requests: the listeners' day of requests is left whole
  assert.equal([...w.r2.keys.keys()].filter((k) => k.startsWith('lyrics/') && !k.startsWith(QUEUE_PREFIX)).length, 0);

  assert.deepEqual((await runAsWorkflow(w.env)).last, { id: '1', state: 'done', lines: 2, next: false, waiting: 0 });
  assert.deepEqual((await runAsWorkflow(w.env)).last, { id: null, next: false, waiting: 0 });
  assert.deepEqual((await (await ask(w.env, 'GET')).json()).tracks.map((t) => [t.id, t.state, t.lines]), [['2', 'done', 2], ['1', 'done', 2]]);
});

test('onlyThisRepositorysWorkflowMayRunIt', async () => {
  const w = world();
  await send(w.env);
  const now = Math.floor(Date.now() / 1000);
  for (const [why, token] of [
    ['no token', null],
    ['a person', 't'],
    ['another audience', await tokenFor({ aud: 'soutalahzan-thumbs' })],
    ['another workflow', await tokenFor({ workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/thumbs.yml@refs/heads/main' })],
    ['another branch', await tokenFor({ ref: 'refs/heads/feat/x', workflow_ref: 'zafirai121/sout_al_ahzan_web/.github/workflows/lyrics-queue.yml@refs/heads/feat/x' })],
    ['a fork', await tokenFor({ repository: 'someone/sout_al_ahzan_web' })],
    ['expired', await tokenFor({ exp: now - 10 })],
    ['not signed by GitHub', await tokenFor({}, stranger.privateKey)],
  ]) {
    const { res } = await runAsWorkflow(w.env, token);
    assert.equal(res.status, 403, why);
  }
  // Nothing was timed
  assert.equal(w.g.calls.length, 0);
  assert.equal(w.r2.keys.get(`${QUEUE_PREFIX}1`).customMetadata.state, 'waiting');
  assert.equal((await runAsWorkflow({ ...w.env, GEMINI_API_KEY: undefined })).res.status, 500);
});

test('theLineIsKeptOpenWhileGeminiListens', async () => {
  const w = world();
  await send(w.env);
  let hear;
  geminiHold = new Promise((r) => (hear = r));
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const res = await run.onRequestPost({
      env: w.env,
      request: new Request('https://x/api/lyrics-queue-run', { method: 'POST', headers: { authorization: `Bearer ${await tokenFor()}` } }),
      waitUntil: () => {},
    });
    const reader = res.body.getReader();
    const got = [];
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        got.push(new TextDecoder().decode(value));
      }
    })();
    // Until Gemini answers, an empty line every 15 seconds
    while (!w.g.calls.some((c) => c.url.includes(':generateContent'))) await new Promise((r) => setImmediate(r));
    mock.timers.tick(run.KEEPALIVE_MS);
    mock.timers.tick(run.KEEPALIVE_MS);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(got, ['\n', '\n']);
    hear();
    await pump;
    assert.equal(got.length, 3);
    assert.deepEqual(JSON.parse(got[2]), { id: '1', state: 'done', lines: 2, next: false, waiting: 0 });
  } finally {
    mock.timers.reset();
    geminiHold = null;
  }
});

test('whatGeminiCouldNotDoIsKeptOnTheEntry', async () => {
  const o = run.outcomeOf;
  assert.deepEqual(o(200, { status: 'done', lines: [1, 2, 3] }, 0), { state: 'done', lines: 3 });
  // Timed again and failed: the lines timed before stay, said as not timed
  assert.deepEqual(o(200, { status: 'done', lines: [1], error: 'failed' }, 0), { state: 'failed', why: 'failed' });
  assert.deepEqual(o(200, { status: 'failed' }, 0), { state: 'failed', why: 'failed' });
  assert.deepEqual(o(404, {}, 0), { state: 'removed' });
  assert.deepEqual(o(413, {}, 0), { state: 'failed', why: 'too-long' });
  assert.deepEqual(o(422, { error: 'no text' }, 0), { state: 'failed', why: 'words' });
  assert.deepEqual(o(422, { error: 'unsupported file' }, 0), { state: 'failed', why: 'file' });
  assert.deepEqual(o(202, {}, 1), { state: 'waiting', tries: 1, stop: true });
  // Busy: tried again on the next rounds, then said
  assert.deepEqual(o(503, {}, 0), { state: 'waiting', tries: 1, stop: true });
  assert.deepEqual(o(502, {}, 1), { state: 'waiting', tries: 2, stop: true });
  assert.deepEqual(o(503, {}, QUEUE_TRIES - 1), { state: 'failed', why: 'busy', tries: QUEUE_TRIES });
  assert.deepEqual(o(400, {}, 0), { state: 'failed', why: 'unavailable' });

  // Gemini refused: failed, the rest of the queue goes on
  const refused = world({ rows: { 1: trackRow(), 2: trackRow({ id: 2 }) }, gemini: { status: 400 } });
  await send(refused.env, 1);
  await new Promise((r) => setTimeout(r, 5));
  await send(refused.env, 2);
  assert.deepEqual((await runAsWorkflow(refused.env)).last, { id: '1', state: 'failed', why: 'failed', next: true, waiting: 1 });
  assert.equal(refused.r2.keys.get(`${QUEUE_PREFIX}1`).customMetadata.error, 'failed');
  assert.equal(refused.rows[1].lyrics_status, 'failed');

  // Gemini busy: waits for the next round, and the round ends there
  const busy = world({ rows: { 1: trackRow(), 2: trackRow({ id: 2 }) }, gemini: { noUpload: true } });
  await send(busy.env, 1);
  await new Promise((r) => setTimeout(r, 5));
  await send(busy.env, 2);
  assert.deepEqual((await runAsWorkflow(busy.env)).last, { id: '1', state: 'waiting', next: false, waiting: 2 });
  assert.equal(busy.r2.keys.get(`${QUEUE_PREFIX}1`).customMetadata.tries, '1');
  assert.equal(busy.rows[1].lyrics_status, 'none');
  await runAsWorkflow(busy.env);
  assert.deepEqual((await runAsWorkflow(busy.env)).last, { id: '1', state: 'failed', why: 'busy', next: true, waiting: 1 });

  // A track gone: off the queue
  const gone = world();
  await send(gone.env);
  delete gone.rows[1];
  assert.deepEqual((await runAsWorkflow(gone.env)).last, { id: '1', state: 'removed', next: false, waiting: 0 });
  assert.equal(gone.r2.keys.size, 0);
});

test('aTrackTimedByHandLeavesTheQueue', async () => {
  // Saved by hand in the studio: off the queue
  const w = world();
  await send(w.env);
  const saved = await timing.onRequestPost({
    env: w.env,
    request: new Request('https://x/api/lyrics-timing', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ id: 1, text: POEM, lines: [{ time: 3, text: 'يا حسين' }, { time: 9, text: 'يا مظلوم' }] }) }),
  });
  assert.equal(saved.status, 200);
  assert.equal(w.r2.keys.size, 0);

  // Taken off while Gemini was at it: not put back
  const later = world();
  await send(later.env);
  const result = await run.runNext(later.env, async (env, id, caller, force) => {
    assert.deepEqual([id, caller, force], ['1', run.RUNNER, true]);
    await env.R2.delete(`${QUEUE_PREFIX}1`);
    return Response.json({ status: 'done', lines: [{ time: 1, text: 'يا حسين' }] });
  });
  assert.equal(result.state, 'done');
  assert.equal(later.r2.keys.size, 0);
});

test('theWorkflowAsksEveryFiveMinutesWithNoSecret', () => {
  assert.ok(existsSync(new URL(run.WORKFLOW.workflow, root)));
  const yml = read(run.WORKFLOW.workflow);
  assert.match(yml, /schedule:\n\s+- cron: '\*\/5 \* \* \* \*'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /permissions:\n\s+contents: read\n\s+id-token: write/);
  assert.match(yml, /concurrency:\n\s+group: lyrics-queue\n\s+cancel-in-progress: false/);
  assert.match(yml, /timeout-minutes: 60/);
  assert.ok(yml.includes(`AUDIENCE: ${run.WORKFLOW.audience}`));
  assert.ok(yml.includes('RUN_URL: https://web.soutalahzan.com/api/lyrics-queue-run'));
  // Waits as long as Gemini may take, a fresh token each track, and stops when told
  assert.match(yml, /--max-time 1500/);
  assert.match(yml, /ACTIONS_ID_TOKEN_REQUEST_URL&audience=\$AUDIENCE/);
  assert.match(yml, /\.next'\)" = true \] \|\| break/);
  // The site down a moment is no failure; refused is
  assert.match(yml, /::warning::no answer from the site"; exit 0;/);
  assert.match(yml, /has\("error"\)' >\/dev\/null; then echo "::error::\$answer"; exit 1;/);
  // Nothing to keep secret: no secrets, no checkout of the code
  assert.doesNotMatch(yml, /secrets\./);
  assert.doesNotMatch(yml, /actions\/checkout/);
  assert.equal(run.WORKFLOW.ref, 'refs/heads/main');
  assert.equal(run.WORKFLOW.repository, 'zafirai121/sout_al_ahzan_web');
});

// ---------- The studio ----------

test('theStudioSendsAndShowsWhatIsReadyToLookOver', () => {
  const page = read('src/app/studio/page.tsx');
  const data = read('src/lib/studio_data.ts');
  // Through the queue's own endpoint, as the admin
  assert.match(data, /fetch\('\/api\/lyrics-queue', \{\s*method: 'POST'/);
  assert.match(data, /fetch\(`\/api\/lyrics-queue\?id=\$\{id\}`, \{ method: 'DELETE'/);
  assert.match(page, /await queueTrack\(await token\(\), id, text\)/);
  // Asked before what was timed is replaced; the draft let go once sent
  assert.match(page, /window\.confirm\('سيستبدل Gemini توقيت السطور الحالي حين يصل دوره\. هل ترسله؟'\)/);
  assert.match(page, /setQueued\(\{ id, state: 'waiting', at: result\.at \}\);/);
  // The admin goes on: told so, with the way back to the list
  assert.match(page, /انتقل إلى مقطع آخر إن شئت، وستجده في «جاهزة للمراجعة»/);
  assert.match(page, /<button type="button" onClick=\{back\}>إلى المقاطع<\/button>/);
  // Home: ready, waiting, failed, each with its tracks
  for (const label of ['جاهزة للمراجعة', 'بانتظار Gemini', 'تعذّر توقيتها']) assert.ok(page.includes(`label: '${label}'`), label);
  // Read again as it comes back to the screen, and every minute while some wait
  assert.match(page, /const timer = waiting \? window\.setInterval\(again, 60 \* 1000\) : 0;/);
  // Looked over: off the list and back to it; saved by hand or timed now: off the list too
  assert.match(page, /onClick=\{\(\) => takeOff\(true\)\}><Check size=\{16\} aria-hidden="true" \/> التوقيت صحيح/);
  assert.match(page, /setGemini\(null\);\s*setQueued\(null\);\s*setSaved\('ok'\);/);
  assert.match(page, /if \(queued\) \{\s*setQueued\(null\);\s*unqueue\(await token\(\), id\);/);
  // Why a track was not timed is said in words, each one
  for (const why of ['failed', 'busy', 'too-long', 'words', 'file', 'unavailable']) assert.match(data, new RegExp(`\\n  '?${why}'?: '`), why);
  // The gold is the gradient, never flat
  const css = read('src/app/studio/studio.css');
  assert.match(css, /\.studio-timed\.is-ready \{[^}]*background: var\(--gold-gradient\);/);
  assert.doesNotMatch(css, /#e9c45f|#d9b546|#c9a227|#d4af37/i);
});
