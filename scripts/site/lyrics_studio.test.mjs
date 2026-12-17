// The lyrics studio (/studio): the admin times a track's words by hand on a
// phone (src/lib/studio_timing.ts), keeps them through /api/lyrics-timing
// (functions/api/lyrics-timing.js), and the studio installs as an app of its
// own (public/studio-manifest.json). Gemini leaves lines timed by hand alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { lyricUnits, manualLines, MANUAL } from '../../cloudflare/lyrics.js';
import { cleanLyricsText } from '../../cloudflare/lyrics_submit.js';
import {
  REACTION, SPEEDS, FIRST_SPEED, carryStamps, clock, lineMap, linesOf, nextLine, nudge, stamp, stampsOf, studioWords, tapTime,
  undoTarget, untimed, without,
} from '../../src/lib/studio_timing.ts';
import { SOURCE_SAID } from '../../src/lib/synced_lyrics.ts';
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
      if (method === 'PATCH') hit.forEach((t) => Object.assign(t, JSON.parse(init.body)));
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
