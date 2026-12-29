// The scheduled jobs and the database's monthly allowance: a warning before it
// is used up (scripts/usage-watch.mjs, .github/workflows/usage-watch.yml), and
// the covers' job reading the library's files instead of the whole table
// (scripts/library-covers.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAIL_AT, WARN_AT, monthly, watch } from '../usage-watch.mjs';
import { coverLinks } from '../library-covers.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-29T12:00:00Z');

/** What the watch says, the database answering [status] and the logs [clients] (null: refused) */
async function said({ status = 200, token = 'read-only', clients = [], logs = 200 } = {}) {
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push({ url: String(url), init });
    if (String(url).includes('/rest/v1/')) return Response.json(status === 200 ? [{ id: 1 }] : { message: 'exceed_egress_quota' }, { status });
    return Response.json(logs === 200 ? { result: clients, error: null } : { message: 'Forbidden' }, { status: logs });
  };
  return { ...(await watch({ fetcher, token, now: NOW })), asked };
}

test('aDatabaseThatRefusesFailsTheRunSoItsOwnerIsWrittenTo', async () => {
  const got = await said({ status: 402 });
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /::error::.*قاعدة البيانات متوقفة/);
  // Down a moment is not that: said, no mail
  const down = await said({ status: 503, token: '' });
  assert.equal(down.ok, true);
  assert.match(down.lines.join('\n'), /::warning::/);
});

test('aDayThatWouldUseUpTheMonthsAllowanceFailsTheRunBeforeItDoes', async () => {
  const day = (rows) => [{ client: 'android', requests: '300', rows: String(rows) }, { client: 'site', requests: 9, rows: 1000 }];
  const quiet = await said({ clients: day(300_000) });
  assert.equal(quiet.ok, true);
  assert.doesNotMatch(quiet.lines.join('\n'), /::error::|::warning::/);
  // Within the allowance but not by much: said in the run, no mail every day for it
  const near = await said({ clients: day(1_300_000) });
  assert.equal(near.ok, true);
  assert.match(near.lines.join('\n'), /::warning::.*قريب من الحد/);
  const heavy = await said({ clients: day(1_700_000) });
  assert.equal(heavy.ok, false);
  const text = heavy.lines.join('\n');
  assert.match(text, /::error::.*قبل نهاية الشهر/);
  // Who read the most, first
  assert.match(text, /تطبيق أندرويد: 1,700,000 صف/);
  assert.ok(text.indexOf('تطبيق أندرويد') < text.indexOf('الموقع:'));
  // The line is drawn below the allowance itself, not at it
  assert.ok(WARN_AT < FAIL_AT && FAIL_AT < 5);
  assert.ok(monthly(1_600_000) > FAIL_AT && monthly(1_400_000) < FAIL_AT);
});

test('onlyTheLastDaysLogsAreAskedWithTheReadingKey', async () => {
  const { asked } = await said();
  assert.equal(asked.length, 2);
  // A few bytes of the database
  assert.match(asked[0].url, /\/rest\/v1\/reciters\?select=id&limit=1$/);
  const logs = new URL(asked[1].url);
  assert.equal(logs.origin + logs.pathname, 'https://api.supabase.com/v1/projects/ckhtndmrcypkqrpjlzli/analytics/endpoints/logs');
  assert.equal(asked[1].init.method ?? 'GET', 'GET');
  assert.equal(asked[1].init.headers.authorization, 'Bearer read-only');
  assert.equal(Date.parse(logs.searchParams.get('iso_timestamp_end')) - Date.parse(logs.searchParams.get('iso_timestamp_start')), 24 * 3600 * 1000);
  // Nothing of who the visitors are
  assert.doesNotMatch(logs.searchParams.get('sql'), /_ip|authorization/);
});

test('withoutAKeyOrWithARefusedOneItSaysTheEarlyWarningIsOff', async () => {
  const none = await said({ token: '' });
  assert.equal(none.ok, true);
  assert.equal(none.asked.length, 1);
  assert.match(none.lines.join('\n'), /::warning::.*SUPABASE_LOGS_TOKEN/);
  // A key that no longer works would otherwise be a silent warning
  const refused = await said({ logs: 403 });
  assert.equal(refused.ok, false);
  assert.match(refused.lines.join('\n'), /::error::.*403/);
  assert.doesNotMatch(refused.lines.join('\n'), /read-only/);
  // An answer without rows of its own is not "nothing was read"
  assert.equal((await said({ clients: null })).ok, false);
});

test('theWorkflowRunsTwiceADayWithTheKeyFromGitHubsSecrets', () => {
  const yml = read('.github/workflows/usage-watch.yml');
  assert.match(yml, /cron: '17 5,17 \* \* \*'/);
  assert.match(yml, /SUPABASE_LOGS_TOKEN: \$\{\{ secrets\.SUPABASE_LOGS_TOKEN \}\}/);
  assert.match(yml, /node scripts\/usage-watch\.mjs/);
  assert.match(yml, /permissions:\s+contents: read\s/);
  assert.doesNotMatch(yml, /pull_request/);
});

// ---------- The covers' job ----------

const cover = (id) => `https://soutalahzan.com/c/${id}.jpg`;
/** The files and the database as the job finds them */
function covers({ age = 0, files = true, database = true } = {}) {
  const asked = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.host === 'soutalahzan.com') {
      if (!files) return new Response('', { status: 404 });
      if (u.pathname.endsWith('latest.json')) {
        return Response.json({
          version: 1, checked_at: new Date(NOW - age).toISOString(),
          tracks: { url: 'https://soutalahzan.com/library/v1/tracks-1.json', count: 2, max_id: 20 }, reciters: { url: 'https://soutalahzan.com/library/v1/reciters-1.json', count: 1 },
        });
      }
      return Response.json(u.pathname.includes('tracks-') ? [{ id: 20, image_url: cover(20) }, { id: 10, image_url: cover(10) }] : [{ id: 1, image_url: cover('r1') }]);
    }
    asked.push(u.pathname.split('/').pop() + u.search);
    if (!database) return Response.json({}, { status: 402 });
    if (u.pathname.endsWith('reciters')) return Response.json([{ image_url: cover('r1') }]);
    const all = [10, 20, 21].map((id) => ({ image_url: cover(id) }));
    return Response.json(init.headers.range === '0-999' ? (u.searchParams.has('id') ? all.slice(2) : all) : []);
  };
  return { asked, links: () => coverLinks({ fetcher, now: NOW, say: () => {} }) };
}

test('theCoversAreReadFromTheFilesAndOnlyTheTracksSinceFromTheDatabase', async () => {
  const day = covers();
  assert.deepEqual((await day.links()).sort(), [10, 20, 21, 'r1'].map(cover).sort());
  assert.deepEqual(day.asked, ['audio_library?select=image_url&id=gt.20&order=id.asc']);
  // The database refusing: the files' covers all the same
  assert.equal((await covers({ database: false }).links()).length, 3);
  // Files of days ago, or none: the whole table as before
  for (const world of [covers({ age: 48 * 3600 * 1000 }), covers({ files: false })]) {
    assert.equal((await world.links()).length, 4);
    assert.equal(world.asked.some((q) => q.includes('gt.')), false);
  }
  assert.equal((await covers({ age: 48 * 3600 * 1000, database: false }).links()).length, 3);
  await assert.rejects(covers({ files: false, database: false }).links(), /402/);
});

test('theCoversWorkflowTakesBothScriptsWithIt', () => {
  assert.match(read('.github/workflows/thumbs.yml'), /cp scripts\/thumbs\.mjs scripts\/library-covers\.mjs \/tmp\/thumbs\//);
  assert.match(read('scripts/thumbs.mjs'), /import \{ coverLinks \} from '\.\/library-covers\.mjs'/);
  // Run from there on its own: nothing else of the repository
  assert.doesNotMatch(read('scripts/library-covers.mjs'), /^import .*\.\.\//m);
});
