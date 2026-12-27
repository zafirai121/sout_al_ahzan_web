// The lyrics studio (/studio): the admin times a track's words by hand on a
// phone (src/lib/studio_timing.ts), keeps them through /api/lyrics-timing
// (functions/api/lyrics-timing.js), and the studio installs as an app of its
// own (public/studio-manifest.json). Gemini leaves lines timed by hand alone,
// unless the studio's «وقّت بـ Gemini» asks it to time them (src/lib/studio_gemini.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { lyricUnits, manualLines, MANUAL } from '../../cloudflare/lyrics.js';
import { refusedByTheDatabase } from './fakes.mjs';
import { cleanLyricsText } from '../../cloudflare/lyrics_submit.js';
import {
  REACTION, SPEEDS, FIRST_SPEED, carryStamps, clock, lineCount, lineMap, linesOf, nextLine, nudge, stamp, stampsOf, studioWords,
  tapTime, undoTarget, untimed, without, timedText, trackSeconds,
} from '../../src/lib/studio_timing.ts';
import { GEMINI_SAID, POLL_FOR_MS, POLL_MS, timeWithGemini } from '../../src/lib/studio_gemini.ts';
import { SOURCE_SAID, readLyrics, requestLyrics, submitLyrics } from '../../src/lib/synced_lyrics.ts';
import { phoneRedirectScript } from '../../src/lib/phone_redirect.ts';
import { AUTH_RETURN } from '../../src/lib/auth_return.ts';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// ─── Tapping ────────────────────────────────────────────────────────────────

test('aTapIsTakenBackByTheFingersDelayTimesTheSpeed', () => {
  assert.equal(REACTION, 0.2);
  assert.equal(tapTime(10, 1), 9.8);
  assert.equal(tapTime(10, 1.5), 9.7);
  assert.equal(tapTime(10, 2), 9.6);
  // Never before the start
  assert.equal(tapTime(0.1, 2), 0);
  assert.deepEqual([...SPEEDS], [1, 1.25, 1.5, 2]);
  assert.equal(FIRST_SPEED, 1.5);
});

test('nextTimesTheLineAfterTheLastOneTimed', () => {
  assert.equal(nextLine([], 5, 3), 0);
  const s = [{ line: 0, time: 1 }, { line: 1, time: 3 }];
  assert.equal(nextLine(s, 4, 3), 2);
  // Gone back before line 1 was stamped: line 1 again
  assert.equal(nextLine(s, 2, 3), 1);
  assert.equal(nextLine(s, 0.5, 3), 0);
  // Past the last line
  assert.equal(nextLine([...s, { line: 2, time: 5 }], 6, 3), -1);
});

test('stampsGoWhereTheyFallInTime', () => {
  let s = [];
  s = stamp(s, 0, 1);
  s = stamp(s, 1, 4);
  s = stamp(s, 2, 8);
  assert.deepEqual(s.map((x) => x.line), [0, 1, 2]);
  // A chorus sung again: the same line later on
  s = stamp(s, 0, 12);
  assert.deepEqual(s, [{ line: 0, time: 1 }, { line: 1, time: 4 }, { line: 2, time: 8 }, { line: 0, time: 12 }]);
  // Gone back and tapped anew: line 1 timed again, not twice
  const again = stamp(s, nextLine(s, 3.5, 3), 3.5);
  assert.deepEqual(again.map((x) => [x.line, x.time]), [[0, 1], [1, 3.5], [2, 8], [0, 12]]);
  // A second tap on a line just stamped is the same tap
  assert.equal(stamp(s, 0, 12.4), s);
  // Nothing changed in place
  assert.equal(s.length, 4);
});

test('theReviewMovesAStampOnlyBetweenItsNeighbours', () => {
  const s = [{ line: 0, time: 1 }, { line: 1, time: 1.3 }, { line: 2, time: 5 }];
  assert.equal(nudge(s, 1, 0.2)[1].time, 1.5);
  assert.equal(nudge(s, 1, -0.2)[1].time, 1.1);
  assert.equal(nudge(nudge(s, 1, -0.2), 1, -0.2)[1].time, 1);
  assert.equal(nudge(s, 0, -5)[0].time, 0);
  assert.equal(nudge(s, 2, 99)[2].time, 104);
  assert.deepEqual(without(s, 1).map((x) => x.line), [0, 2]);
  assert.equal(nudge(s, 9, 1), s);
});

test('stampsAreKeptAsTheLinesTheViewShows', () => {
  const units = ['يا حسين', 'يا مظلوم', 'يا حسين'];
  const s = [{ line: 0, time: 1 }, { line: 1, time: 4 }, { line: 2, time: 8 }, { line: 0, time: 12 }];
  const lines = linesOf(s, units);
  assert.deepEqual(lines, [{ time: 1, text: 'يا حسين' }, { time: 4, text: 'يا مظلوم' }, { time: 8, text: 'يا حسين' }, { time: 12, text: 'يا حسين' }]);
  // Read back: a line's words at the first line with them; lines not written now dropped
  assert.deepEqual(stampsOf([...lines, { time: 20, text: 'غيرها' }, { time: -1, text: 'يا حسين' }], units).map((x) => [x.line, x.time]),
    [[0, 1], [1, 4], [0, 8], [0, 12]]);
  assert.deepEqual(stampsOf(null, units), []);
  assert.deepEqual(untimed([{ line: 0, time: 1 }], 3), [1, 2]);
  assert.equal(undoTarget(10), 7);
  assert.equal(undoTarget(1), 0);
  assert.equal(clock(83.46), '1:23');
  assert.equal(clock(83.46, true), '1:23.4');
  assert.equal(clock(5, true), '0:05.0');
  assert.equal(clock(NaN), '0:00');
});

test('changingTheWordsKeepsTheTimingOfTheLinesStillThere', () => {
  const before = ['أ أ', 'ب ب', 'ج ج', 'د د'];
  // A word corrected in a line: it keeps its place and its stamp
  assert.deepEqual(lineMap(before, ['أ أ', 'ب بَ', 'ج ج', 'د د']), [0, 1, 2, 3]);
  // A line added: those after it move down
  assert.deepEqual(lineMap(before, ['أ أ', 'جديد', 'ب ب', 'ج ج', 'د د']), [0, 2, 3, 4]);
  // A line taken away: its stamp goes
  assert.deepEqual(lineMap(before, ['أ أ', 'ج ج', 'د د']), [0, -1, 1, 2]);
  // A line split in two: it loses its stamp, the rest keep theirs
  assert.deepEqual(lineMap(before, ['أ أ', 'ب', 'ب', 'ج ج', 'د د']), [0, -1, 3, 4]);
  // A line moved elsewhere loses its stamp (it is no longer sung there); the others keep theirs
  assert.deepEqual(lineMap(before, ['د د', 'أ أ', 'ب ب', 'ج ج']), [1, 2, 3, -1]);
  const s = [{ line: 0, time: 1 }, { line: 1, time: 2 }, { line: 3, time: 4 }];
  assert.deepEqual(carryStamps(s, before, ['أ أ', 'ج ج', 'د د']), { stamps: [{ line: 0, time: 1 }, { line: 2, time: 4 }], dropped: 1 });
  assert.deepEqual(lineMap([], ['أ']), []);
  assert.deepEqual(lineMap(['أ'], []), [-1]);
});

test('theStudioSplitsTheWordsExactlyAsTheServerDoes', () => {
  const raw = '<p>يا حسينُ&nbsp;  يا مظلوم</p>\r\n\n\n\nالسلام  عليك *** يا أبا عبد الله\tلبيك';
  const words = studioWords(raw);
  assert.equal(words.text, cleanLyricsText(raw));
  assert.deepEqual(words.units, lyricUnits(cleanLyricsText(raw)));
  // Kept text, cleaned again on the server, is the same text: the same lines
  assert.equal(cleanLyricsText(words.text), words.text);
  assert.equal(words.problem, null);
  assert.equal(studioWords('قصير').problem, 'text too short');
});

// ─── Keeping it ─────────────────────────────────────────────────────────────

test('linesTimedByHandAreCheckedAsTheyAreKept', () => {
  const units = ['يا حسين', 'يا مظلوم'];
  assert.deepEqual(manualLines([{ time: 1.04, text: 'يا حسين' }, { time: 3.26, text: 'يا مظلوم' }, { time: 9, text: 'يا حسين' }], units, 10),
    [{ time: 1, text: 'يا حسين' }, { time: 3.3, text: 'يا مظلوم' }, { time: 9, text: 'يا حسين' }]);
  for (const bad of [
    [],
    null,
    [{ time: 1, text: 'ليست في النص' }],
    [{ time: 5, text: 'يا حسين' }, { time: 2, text: 'يا مظلوم' }],
    [{ time: 13, text: 'يا حسين' }],
    [{ time: '1', text: 'يا حسين' }],
    [{ time: -1, text: 'يا حسين' }],
    [{ time: Infinity, text: 'يا حسين' }],
    [{ text: 'يا حسين' }],
    ['يا حسين'],
  ]) assert.equal(manualLines(bad, units, 10), null, JSON.stringify(bad));
  assert.equal(manualLines(Array.from({ length: 1501 }, (_, i) => ({ time: i, text: 'يا حسين' })), units), null);
  assert.equal(MANUAL, 'manual');
});

const ADMIN = { id: 'a1', app_metadata: { role: 'admin' } };
const POEM = 'يا حسين\nيا مظلوم';

/** Supabase as the functions see it: the signed-in caller and one track */
function library({ caller = ADMIN, track = { id: 1, status: 'public', user_id: 'u9', file_url: 'https://soutalahzan.com/a.mp3', duration: '0:20', lyrics: POEM, lyrics_status: 'none', synced_lyrics: null, lyrics_updated_at: null, lyrics_sync_source: null } } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = decodeURIComponent(String(url));
    const method = init.method || 'GET';
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('/auth/v1/user')) return caller ? Response.json(caller) : new Response('{}', { status: 401 });
    if (u.includes('/rest/v1/audio_library')) {
      const hit = track && new URL(u).searchParams.get('id') === `eq.${track.id}` ? [track] : [];
      if (method === 'PATCH') {
        const refused = refusedByTheDatabase(JSON.parse(init.body));
        if (refused) return refused;
        hit.forEach((t) => Object.assign(t, JSON.parse(init.body)));
      }
      return Response.json(hit.map((t) => ({ ...t })));
    }
    throw new Error(`unexpected ${u}`);
  };
  return { calls, track, env: { SUPABASE_SERVICE_ROLE_KEY: 's' } };
}
const { onRequestPost: keep } = await import('../../functions/api/lyrics-timing.js');
const lyricsApi = await import('../../functions/api/lyrics.js');
const send = (env, body, token = 't') =>
  keep({ env, request: new Request('https://x/api/lyrics-timing', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }) });
const HAND = [{ time: 1.2, text: 'يا حسين' }, { time: 4.5, text: 'يا مظلوم' }, { time: 9.1, text: 'يا حسين' }];

test('theAdminsTimingIsKeptForEveryone', async () => {
  const d = library();
  const res = await send(d.env, { id: 1, text: `<b>${POEM}</b>`, lines: HAND });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'done', lines: HAND, source: 'manual', text: POEM });
  assert.equal(d.track.lyrics, POEM);
  assert.deepEqual(d.track.synced_lyrics, HAND);
  assert.equal(d.track.lyrics_status, 'done');
  assert.equal(d.track.lyrics_sync_source, 'manual');
  assert.ok(Date.parse(d.track.lyrics_updated_at) > 0);
  // Every listener now reads it, said to be timed by hand
  const got = await (await lyricsApi.onRequestGet({ request: new Request('https://x/api/lyrics?id=1') })).json();
  assert.deepEqual(got, { status: 'done', lines: HAND, source: 'manual', text: POEM });
  assert.equal(SOURCE_SAID.manual, 'مزامنة يدوية');
});

test('onlyTheAdminKeepsATimingAndOnlyARightOne', async () => {
  assert.equal((await send(library({ caller: null }).env, { id: 1, text: POEM, lines: HAND }, '')).status, 401);
  for (const caller of [{ id: 'u1' }, { id: 'g', is_anonymous: true }, { id: 'u2', user_metadata: { role: 'admin' } }]) {
    const d = library({ caller });
    const res = await send(d.env, { id: 1, text: POEM, lines: HAND });
    assert.equal(res.status, 403, JSON.stringify(caller));
    assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
  }
  for (const [body, status, error] of [
    [{ id: 'x', text: POEM, lines: HAND }, 400, 'invalid id'],
    [{ id: 1, text: 'قصير', lines: HAND }, 400, 'text too short'],
    [{ id: 1, text: POEM, lines: [{ time: 1, text: 'سطر آخر' }] }, 400, 'bad lines'],
    [{ id: 1, text: POEM, lines: [{ time: 5, text: 'يا حسين' }, { time: 2, text: 'يا مظلوم' }] }, 400, 'bad lines'],
    // The track is 20 seconds long
    [{ id: 1, text: POEM, lines: [{ time: 30, text: 'يا حسين' }] }, 400, 'bad lines'],
    [{ id: 1, text: POEM, lines: [] }, 400, 'bad lines'],
    [{ id: 2, text: POEM, lines: HAND }, 404, 'track not found'],
  ]) {
    const d = library();
    const res = await send(d.env, body);
    assert.equal(res.status, status, JSON.stringify(body));
    assert.equal((await res.json()).error, error);
    assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
  }
  const d = library();
  assert.equal((await keep({ env: {}, request: new Request('https://x', { method: 'POST', body: '{}' }) })).status, 500);
  assert.equal(d.calls.length, 0);
});

test('geminiLeavesLinesTimedByHandAlone', async () => {
  const d = library({ caller: { id: 'u1' } });
  Object.assign(d.track, { lyrics_status: 'done', synced_lyrics: HAND, lyrics_sync_source: 'manual', lyrics_updated_at: '2026-12-01T00:00:00Z' });
  const res = await lyricsApi.onRequestPost({
    env: { SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k', R2: {} },
    request: new Request('https://x/api/lyrics', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ id: 1 }) }),
  });
  assert.deepEqual(await res.json(), { status: 'done', lines: HAND, source: 'manual', text: POEM });
  assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
  // A timing on its way to Gemini gives its lock back only while the row is still being timed
  assert.match(read('functions/api/lyrics.js'), /audio_library\?id=eq\.\$\{id\}&lyrics_status=eq\.processing/);
  // The batch script passes them over, --force or not
  const py = read('scripts/batch_lyrics.py');
  assert.match(py, /^MANUAL = "manual"$/m);
  assert.match(py, /or=\(lyrics_sync_source\.is\.null,lyrics_sync_source\.neq\.\{MANUAL\}\)/);
  assert.match(py, /if row\.get\("lyrics_sync_source"\) == MANUAL:/);
  // The site asks before the admin's own Gemini button replaces them
  assert.match(read('src/components/SyncedLyrics.tsx'), /state\.source === 'manual'[\s\S]*?window\.confirm/);
});

test('theColumnMayHoldManual', () => {
  const sql = read('supabase/migrations/add_manual_lyrics_sync.sql');
  assert.match(sql, /begin;[\s\S]*drop constraint if exists audio_library_lyrics_sync_source_check;[\s\S]*lyrics_sync_source in \('aligned_from_text', 'transcribed', 'manual'\)[\s\S]*commit;/);
  // The one before stays as it was
  assert.match(read('supabase/migrations/add_pending_lyrics_and_sync_mode.sql'), /lyrics_sync_source in \('aligned_from_text', 'transcribed'\)\)/);
});

// ─── Gemini in the studio ───────────────────────────────────────────────────

const TIMED = [{ time: 1.4, text: 'يا حسين' }, { time: 4.9, text: 'يا مظلوم' }];

/** The site's lyrics calls as the studio makes them, answering as told; [log]: what was asked */
function fakeCalls({ submit = { ok: true, status: 'applied' }, answers = [] } = {}) {
  const log = [];
  const next = () => answers.shift() ?? { status: 'processing', text: POEM };
  return {
    log,
    calls: {
      submit: async (...args) => (log.push(['submit', ...args]), submit),
      request: async (...args) => (log.push(['request', ...args]), next()),
      read: async (...args) => (log.push(['read', ...args]), next()),
      wait: async (ms) => log.push(['wait', ms]),
    },
  };
}

test('geminiTimesTheWordsAndTheyComeBackForReview', async () => {
  // New words: kept first, then timed again by force (the admin's)
  let f = fakeCalls({ answers: [{ status: 'done', lines: TIMED, source: 'aligned_from_text', text: POEM }] });
  assert.deepEqual(await timeWithGemini(f.calls, 'tok', 27523, POEM, true), { ok: true, lines: TIMED });
  assert.deepEqual(f.log, [['submit', '27523', 'tok', POEM], ['request', '27523', 'tok', POEM, true]]);
  // The track's own words: only timed again
  f = fakeCalls({ answers: [{ status: 'done', lines: TIMED, source: 'aligned_from_text', text: POEM }] });
  assert.equal((await timeWithGemini(f.calls, 'tok', 1, POEM, false)).ok, true);
  assert.deepEqual(f.log.map((c) => c[0]), ['request']);
  // Being timed: asked again every few seconds until it is
  f = fakeCalls({ answers: [{ status: 'processing', text: POEM }, { status: 'processing', text: POEM }, { status: 'done', lines: TIMED, source: 'aligned_from_text', text: POEM }] });
  assert.deepEqual(await timeWithGemini(f.calls, 'tok', 1, POEM, false), { ok: true, lines: TIMED });
  assert.deepEqual(f.log.map((c) => c[0]), ['request', 'wait', 'read', 'wait', 'read']);
  assert.deepEqual(f.log.filter((c) => c[0] === 'wait').map((c) => c[1]), [POLL_MS, POLL_MS]);
  assert.deepEqual(f.log.find((c) => c[0] === 'read'), ['read', '1']);
  // Not done after six minutes: left to finish on the server
  f = fakeCalls();
  assert.deepEqual(await timeWithGemini(f.calls, 'tok', 1, POEM, false), { ok: false, error: 'slow' });
  assert.equal(f.log.filter((c) => c[0] === 'read').length, POLL_FOR_MS / POLL_MS);
});

test('whatGeminiCouldNotDoIsSaid', async () => {
  const said = async (answer, newText = false, submit) => (await timeWithGemini(fakeCalls({ answers: [answer], submit }).calls, 'tok', 1, POEM, newText));
  // Failed this time: the lines timed before stayed (also when found so while asking again)
  assert.deepEqual(await said({ status: 'done', lines: HAND, source: 'manual', text: POEM, kept: true }), { ok: false, error: 'kept' });
  assert.deepEqual(await said({ status: 'done', lines: HAND, source: 'manual', text: POEM }), { ok: false, error: 'kept' });
  assert.deepEqual(await said({ status: 'failed', text: POEM }), { ok: false, error: 'failed' });
  assert.deepEqual(await said({ status: 'none', text: POEM }), { ok: false, error: 'busy' });
  assert.deepEqual(await said({ status: 'none', text: '' }), { ok: false, error: 'words' });
  for (const [reason, error] of [['sign-in', 'session'], ['guest', 'session'], ['too-long', 'too-long'], ['busy', 'busy'], ['limit-site', 'unavailable'], ['unavailable', 'unavailable']]) {
    assert.deepEqual(await said({ status: 'blocked', reason, text: POEM }), { ok: false, error }, reason);
  }
  // Words not kept: Gemini is not asked
  for (const [submit, error] of [[{ ok: false, error: 'sign-in' }, 'session'], [{ ok: false, error: 'short' }, 'words'], [{ ok: false, error: 'unavailable' }, 'words'], [{ ok: true, status: 'pending' }, 'session']]) {
    const f = fakeCalls({ submit });
    assert.deepEqual(await timeWithGemini(f.calls, 'tok', 1, POEM, true), { ok: false, error }, JSON.stringify(submit));
    assert.deepEqual(f.log.map((c) => c[0]), ['submit']);
  }
  // Every one said in Arabic
  for (const error of ['busy', 'failed', 'kept', 'too-long', 'session', 'words', 'slow', 'unavailable']) assert.match(GEMINI_SAID[error], /[\u0600-\u06FF]/, error);
});

/** The studio's calls answered by the site's own functions, with no file for Gemini to hear */
async function siteAnswers() {
  const { onRequestPost: submitApi } = await import('../../functions/api/lyrics-submit.js');
  const env = { SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k', R2: { get: async () => null, put: async () => {}, list: async () => ({ objects: [] }) } };
  const supabase = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith('/api/')) return supabase(url, init);
    const request = new Request(`https://x${u}`, init);
    if (u.startsWith('/api/lyrics-submit')) return submitApi({ env, request });
    if (u.startsWith('/api/lyrics')) return (init.method === 'POST' ? lyricsApi.onRequestPost : lyricsApi.onRequestGet)({ env, request });
    throw new Error(`unexpected ${u}`);
  };
  return { submit: (id, token, text) => submitLyrics(id, token, text), request: requestLyrics, read: readLyrics, wait: async () => {} };
}

test('theStudiosGeminiGoesThroughTheSitesOwnFunctions', async () => {
  // Timed by hand, timed again by the admin, and Gemini fails: the hand's lines stay
  let d = library();
  Object.assign(d.track, { lyrics_status: 'done', synced_lyrics: HAND, lyrics_sync_source: 'manual', lyrics_updated_at: '2026-12-01T00:00:00Z' });
  assert.deepEqual(await timeWithGemini(await siteAnswers(), 't', 1, POEM, false), { ok: false, error: 'kept' });
  assert.deepEqual(d.track.synced_lyrics, HAND);
  assert.equal(d.track.lyrics_status, 'done');
  assert.equal(d.track.lyrics_sync_source, 'manual');
  // It was asked by force: the lock was taken on a track already timed
  assert.ok(d.calls.some((c) => c.method === 'PATCH' && c.body?.lyrics_status === 'processing'));
  // New words: kept as the track's at once, then Gemini is asked (and fails here)
  d = library();
  const words = 'يا حسين\nيا مظلوم\nيا غريب الدار';
  assert.deepEqual(await timeWithGemini(await siteAnswers(), 't', 1, words, true), { ok: false, error: 'failed' });
  assert.equal(d.track.lyrics, words);
  assert.equal(d.track.lyrics_status, 'failed');
  assert.equal(d.track.lyrics_sync_source, null);
  // Only the admin: a member's request by force is refused, and their words wait for review
  d = library({ caller: { id: 'u1' } });
  Object.assign(d.track, { lyrics_status: 'done', synced_lyrics: HAND, lyrics_sync_source: 'manual', lyrics_updated_at: '2026-12-01T00:00:00Z' });
  assert.deepEqual(await timeWithGemini(await siteAnswers(), 't', 1, POEM, false), { ok: false, error: 'session' });
  assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
});

test('theAdminMayHaveATrackOfUpToAnHourTimed', async () => {
  const R2 = { get: async () => null, put: async () => {}, list: async () => ({ objects: [] }) };
  const ask = (caller, duration) => {
    const d = library({ caller });
    d.track.duration = duration;
    const res = lyricsApi.onRequestPost({
      env: { SUPABASE_SERVICE_ROLE_KEY: 's', GEMINI_API_KEY: 'k', R2 },
      request: new Request('https://x/api/lyrics', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ id: 1 }) }),
    });
    return { d, res };
  };
  // «اشكروها»: 33:15. A listener is refused before anything is taken
  let { d, res } = ask({ id: 'u1' }, '33:15');
  assert.equal((await res).status, 413);
  assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
  // The admin's goes on to Gemini (the file, missing here, is where it stops)
  ({ d, res } = ask(ADMIN, '33:15'));
  assert.equal((await res).status, 200);
  assert.ok(d.calls.some((c) => c.method === 'PATCH' && c.body?.lyrics_status === 'processing'));
  // Over an hour: not even the admin's
  ({ d, res } = ask(ADMIN, '1:00:01'));
  assert.equal((await res).status, 413);
  assert.equal(d.calls.some((c) => c.method === 'PATCH'), false);
  // The studio says so, and waits long enough for an hour's track
  assert.equal(GEMINI_SAID['too-long'], 'هذا المقطع أطول من ساعة، ولا يوقّته Gemini. وقّته يدوياً.');
  assert.equal(POLL_FOR_MS, 10 * 60 * 1000);
});

test('theStudioOffersGeminiAndTimingByHand', () => {
  const page = read('src/app/studio/page.tsx');
  // Through the site's own calls
  assert.match(page, /const GEMINI_CALLS: GeminiCalls = \{[\s\S]*?submitLyrics\(trackId, accessToken, text\)[\s\S]*?request: requestLyrics,[\s\S]*?read: readLyrics,/);
  assert.match(page, /timeWithGemini\(GEMINI_CALLS, await token\(\), id, sent, newText\)/);
  // Asked before what was timed is replaced; then put up for review
  assert.match(page, /current\.current\.length && !window\.confirm\('سيستبدل Gemini توقيت السطور الحالي\. هل تتابع؟'\)/);
  assert.match(page, /setGemini\(\{ status: 'ok', lines: fresh\.length \}\);\s*setTab\('review'\);/);
  // Every way, on the words and in an empty review: sent to Gemini (the first), by hand, or now while waiting
  assert.equal(page.match(/<TimeButtons\s/g).length, 2);
  assert.equal(page.match(/onSend=\{sendToGemini\}\s+onNow=\{askGemini\}/g).length, 2);
  assert.match(page, /'أرسل إلى Gemini'/);
  assert.match(page, /توقيت يدوي/);
  assert.match(page, /'أو وقّت الآن وانتظر النتيجة هنا'/);
  // Nothing saved or changed by hand while Gemini works
  assert.match(page, /disabled=\{saving \|\| working \|\|/);
  assert.match(page, /if \(changed === was \|\| busy\.current\) return;/);
  // In review a line tapped as it starts moves there, no further than its neighbours
  assert.match(page, /apply\(nudge\(current\.current, i, when - s\.time\), when\)/);
  // Its two buttons never break their words: one under the other when they do not fit
  const css = read('src/app/studio/studio.css');
  assert.match(css, /\.studio-time-ways \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.studio-time-ways \.studio-btn \{[^}]*white-space: nowrap;/);
  // The gold is the gradient, never flat
  assert.doesNotMatch(read('src/app/studio/studio.css'), /#e9c45f|#d9b546|#c9a227|#d4af37/i);
});

test('linesAreCountedAsArabicCountsThem', () => {
  const ar = new Intl.NumberFormat('ar-u-nu-arab').format;
  assert.equal(lineCount(1, ar), 'سطر واحد');
  assert.equal(lineCount(2, ar), 'سطران');
  assert.equal(lineCount(3, ar), '٣ أسطر');
  assert.equal(lineCount(10, ar), '١٠ أسطر');
  assert.equal(lineCount(11, ar), '١١ سطراً');
  assert.equal(lineCount(54, ar), '٥٤ سطراً');
  assert.equal(lineCount(100, ar), '١٠٠ سطر');
  assert.equal(lineCount(103, ar), '١٠٣ أسطر');
  assert.equal(lineCount(0), '0 سطر');
});

// ─── An app of its own ──────────────────────────────────────────────────────

const pngSize = (path) => {
  const bytes = readFileSync(new URL(path, root));
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG', path);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

test('theStudioInstallsApartFromTheSite', () => {
  const manifest = JSON.parse(read('public/studio-manifest.json'));
  assert.equal(manifest.id, '/studio');
  assert.equal(manifest.start_url, '/studio');
  assert.equal(manifest.scope, '/studio');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.dir, 'rtl');
  assert.notEqual(manifest.name, JSON.parse(read('public/manifest.json')).name);
  const sizes = manifest.icons.map((i) => [i.sizes, i.purpose]);
  assert.deepEqual(sizes, [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
  for (const icon of manifest.icons) assert.deepEqual(pngSize(`public${icon.src}`), icon.sizes.split('x').map(Number), icon.src);
  assert.deepEqual(pngSize('public/studio-180.png'), [180, 180]);
  const layout = read('src/app/studio/layout.tsx');
  assert.match(layout, /manifest: '\/studio-manifest\.json'/);
  assert.match(layout, /robots: \{ index: false, follow: false \}/);
  assert.match(read('src/app/robots.ts'), /'\/studio'/);
  // None of the site's bars or player around it
  assert.match(read('src/components/ClientLayout.tsx'), /pathname\.startsWith\('\/studio'\)\) \{\s*return <AuthProvider>\{children\}<\/AuthProvider>;/);
});

test('phonesStayInTheStudio', () => {
  const script = phoneRedirectScript(AUTH_RETURN);
  for (const address of ['/studio', '/studio?track=12', '/studio/']) {
    let went = null;
    const url = new URL(address, 'https://web.soutalahzan.com');
    const location = { pathname: url.pathname, search: url.search, hash: '', replace: (to) => { went = to; } };
    vm.runInNewContext(script, {
      navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36' },
      location, window: { innerWidth: 390, location }, URLSearchParams, encodeURIComponent,
    });
    assert.equal(went, null, address);
  }
});

// ─── Words that come with their times ───────────────────────────────────────

// As Gemini's app gave them for «ما سامحك» (an unseen mark before each line, as copied)
const WITH_TIMES = [
  'document:',
  'المقدمة واللازمة الأولى (~00:00 – 01:05)',
  '[00:00] (مقدمة صوتية ومؤثرات)',
  '[00:07] ما سامحك',
  '[00:11] ما سامحك.. عذرك أرفضه و لا تجي لزيارتي',
  '[00:22] ما سامحك.. وبموتي ما أقبل تشيّع جنازتي',
  '[00:33] ما سامحك.. ما سامحك',
  '[00:42] (دخول الإيقاع والجمهور)',
  '[00:42] ما سامحك.. عذرك أرفضه و لا تجي لزيارتي',
  'المقطع الأول (~01:05 – 02:32)',
  '[01:05] ما أسامح والعذر ما ينقبل / إنت طبعك مايل و ما تنعدل',
  '[01:13] (إعادة) ما أسامح والعذر ما ينقبل / إنت طبعك مايل و ما تنعدل',
  '[01:49] (إعادة ثالثة) لا والعصر لا والضحى / لا ترجّه مني امسامحه',
  '[03:09] (كلمة إهداء للسيد عبد الخالق المحنّى)',
  '[04:40] ما سامحك.. عذرك أرفضه و لا تجي لزيارتي / وبموتي ما أقبل تشيّع جنازتي (×2)',
  '[06:06] هو علي خير العمل (×3 — حتى ~06:15)',
  '[15:17] ما سامحك.. ما سامحك (الختام)  ',
  'ملاحظ',
].map((line) => `\u200b${line}`).join('\n');

test('wordsPastedWithTheirTimesAreTimedFromThem', () => {
  const got = timedText(WITH_TIMES);
  // Each line once, in the order first sung; what is said about the singing left out
  assert.deepEqual(got.text.split('\n'), [
    'ما سامحك',
    'ما سامحك.. عذرك أرفضه و لا تجي لزيارتي',
    'ما سامحك.. وبموتي ما أقبل تشيّع جنازتي',
    'ما سامحك.. ما سامحك',
    'ما أسامح والعذر ما ينقبل / إنت طبعك مايل و ما تنعدل',
    'لا والعصر لا والضحى / لا ترجّه مني امسامحه',
    'ما سامحك.. عذرك أرفضه و لا تجي لزيارتي / وبموتي ما أقبل تشيّع جنازتي',
    'هو علي خير العمل',
  ]);
  // Every line as sung, a chorus each time it comes
  assert.deepEqual(got.stamps, [
    { line: 0, time: 7 }, { line: 1, time: 11 }, { line: 2, time: 22 }, { line: 3, time: 33 }, { line: 1, time: 42 },
    { line: 4, time: 65 }, { line: 4, time: 73 }, { line: 5, time: 109 }, { line: 6, time: 280 }, { line: 7, time: 366 }, { line: 3, time: 917 },
  ]);
  assert.equal(got.lines, 11);
  assert.equal(got.beyond, 0);
  // The words as the server splits them: every line kept is one of them
  assert.deepEqual(lyricUnits(cleanLyricsText(got.text)), got.text.split('\n'));
  const end = trackSeconds('15:20');
  assert.ok(manualLines(got.stamps.map((s) => ({ time: s.time, text: got.text.split('\n')[s.line] })), lyricUnits(got.text), end));
  // A time after the track's end is left out, and said
  const shorter = timedText(WITH_TIMES, 10 * 60);
  assert.equal(shorter.beyond, 1);
  assert.equal(shorter.stamps.at(-1).time, 366);
});

test('timesAreReadAsTheyComeWritten', () => {
  const lines = (raw) => timedText(raw)?.stamps.map((s) => s.time);
  assert.deepEqual(lines('[0:05] يا حسين\n[1:02.5] يا مظلوم\n[1:02:03] يا عباس'), [5, 62.5, 3723]);
  assert.deepEqual(lines('(00:05) يا حسين\n00:09 - يا مظلوم\n[٠٠:١٢] يا عباس\n00:15: يا زينب'), [5, 9, 12, 15]);
  // Written out of order: sung in time order
  assert.deepEqual(lines('[00:20] يا مظلوم\n[00:05] يا حسين'), [5, 20]);
  // Arabic digits in the words stay as written
  assert.equal(timedText('[00:05] سنة ٦١ للهجرة\n[00:09] يا حسين').text.split('\n')[0], 'سنة ٦١ للهجرة');
  // Words with no times, or one only: not timed text
  assert.equal(timedText('يا حسين\nيا مظلوم\nيا عباس'), null);
  assert.equal(timedText('[00:05] يا حسين\nيا مظلوم'), null);
  assert.equal(timedText('[00:05] (موسيقى)\n[00:09] (تصفيق)'), null);
  // A time not a time
  assert.equal(timedText('[00:75] يا حسين\n[00:80] يا مظلوم'), null);
});

test('theStudioTakesTheTimesWrittenInTheWords', () => {
  const page = read('src/app/studio/page.tsx');
  // Up to the track's end (its file's length, else as the library says)
  assert.match(page, /timedText\(raw, length \|\| trackEnd\)/);
  assert.match(page, /خذ التوقيت من النص/);
  // Asked first when there is timing already; then up for review, said to be near
  assert.match(page, /window\.confirm\('سيستبدل التوقيت المأخوذ من النص توقيت السطور الحالي\. هل تتابع؟'\)/);
  assert.match(page, /setRaw\(pasted\.text\);\s*setStamps\(pasted\.stamps\);/);
  assert.match(page, /الأوقات المكتوبة تقريبية/);
  assert.match(page, /setTab\('review'\);\s*\};\s*\/\/ Sent to Gemini/);
  // Not sent to Gemini with the times in it
  assert.match(page, /\{units\.length && !pasted \? \(/);
});
