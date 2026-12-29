// Says when the database's monthly allowance is being used too fast, before it
// is used up and the database refuses everything (402) until the next month,
// as on 2026-12-29. Run twice a day by .github/workflows/usage-watch.yml: a run
// that fails is written about to the owner by GitHub.
//
//  1. Asks the database for one row: refused with 402, the run fails.
//  2. With SUPABASE_LOGS_TOKEN (a key that may only read the project's logs,
//     kept in GitHub's secrets by the owner), counts the rows the last day's
//     requests were given and by whom, and fails when a month of such days
//     would come near the allowance. Without the key it says so and stops there.
//
// Supabase has no address that tells the bytes used, and its logs leave the
// size of these answers empty: they are reckoned from the rows, so the figure
// is near, not exact; the exact one is on the organization's usage page.
// The repository's runs are public: only totals are printed.
import { pathToFileURL } from 'node:url';

const PROJECT = 'ckhtndmrcypkqrpjlzli';
const DATABASE = `https://${PROJECT}.supabase.co/rest/v1/reciters?select=id&limit=1`;
const KEY = 'sb_publishable_8jeopxp1S7VUh8hj0B6syA_4rSIaJuN';
const LOGS = `https://api.supabase.com/v1/projects/${PROJECT}/analytics/endpoints/logs`;
const DAY_MS = 24 * 60 * 60 * 1000;

const ALLOWANCE_GB = 5; // the free plan's, a month
// GB a month at the last day's rate: from the first it is said in the run, from the second the run fails
export const WARN_AT = 3.5;
export const FAIL_AT = 4.5;
// A row as it leaves compressed, from 2026-12-28: some 170 MB for some 1.7 million rows
const BYTES_A_ROW = 100;

/** GB a month if every day were given as many [rows] */
export const monthly = (rows) => (rows * BYTES_A_ROW * 30) / 1e9;

const CLIENTS = { android: 'تطبيق أندرويد', webapp: 'تطبيق الويب', site: 'الموقع', edge: 'خادم الموقع', jobs: 'المهام المجدولة والأدوات', other: 'غير ذلك' };

export const SQL = `select client, count() as requests, sum(given) as rows from (
  select multiIf(referer like '%github.io%', 'webapp', referer like '%soutalahzan%', 'site', agent like 'okhttp%', 'android', agent = '', 'edge',
      agent like 'node%' or agent like '%python%' or agent like 'SawtUploader%', 'jobs', 'other') as client,
    if(range like '%-%', toInt64OrZero(extract(range, '-([0-9]+)/')) - toInt64OrZero(extract(range, '^([0-9]+)-')) + 1, 0) as given
  from (select log_attributes['request.headers.referer'] as referer, log_attributes['request.headers.user_agent'] as agent,
      log_attributes['response.headers.content_range'] as range
    from logs where source = 'edge_logs' and log_attributes['response.status_code'] in ('200', '206'))
) group by client order by rows desc limit 20`;

const number = (n) => Math.round(n).toLocaleString('en-US');

/** { ok, lines }: whether the run passes, and what it prints */
export async function watch({ fetcher = fetch, token = '', now = Date.now() } = {}) {
  const lines = [];
  const end = (ok, line) => ({ ok, lines: line ? [...lines, line] : lines });

  const probe = await fetcher(DATABASE, { headers: { apikey: KEY } }).catch((err) => ({ status: 0, ok: false, err }));
  if (probe.status === 402) {
    return end(false, '::error::قاعدة البيانات متوقفة: استُهلك الحد الشهري (402). تعود مع بداية الدورة الجديدة أو بترقية الخطة. الموقع وتطبيق الويب يعملان من ملفات المكتبة، والكلمات وتسجيل الدخول والرفع متوقفة حتى تعود.');
  }
  lines.push(probe.ok ? 'قاعدة البيانات تعمل.' : `::warning::قاعدة البيانات لم تُجب الآن (${probe.status || probe.err?.message}). يُعاد الفحص في الموعد القادم.`);

  if (!token) {
    return end(true, '::warning::التنبيه المبكر غير مفعّل: لم يُضف المفتاح SUPABASE_LOGS_TOKEN في أسرار المستودع (قراءة السجلات فقط). يُفحص توقف القاعدة وحده.');
  }
  const ask = new URLSearchParams({ sql: SQL, iso_timestamp_start: new Date(now - DAY_MS).toISOString(), iso_timestamp_end: new Date(now).toISOString() });
  const res = await fetcher(`${LOGS}?${ask}`, { headers: { authorization: `Bearer ${token}` } }).catch((err) => ({ ok: false, status: err.message }));
  const answer = res.ok ? await res.json().catch(() => null) : null;
  if (!Array.isArray(answer?.result)) {
    return end(false, `::error::تعذّرت قراءة سجلات الاستهلاك (${res.status}). تأكد من صلاحية المفتاح SUPABASE_LOGS_TOKEN؛ وراجع الاستهلاك في صفحة Usage.`);
  }

  const clients = answer.result.map((r) => ({ name: CLIENTS[r.client] ?? CLIENTS.other, rows: Number(r.rows) || 0, requests: Number(r.requests) || 0 }))
    .sort((a, b) => b.rows - a.rows);
  const rows = clients.reduce((sum, c) => sum + c.rows, 0);
  const month = monthly(rows);
  lines.push(`آخر 24 ساعة: ${number(rows)} صف، نحو ${number((rows * BYTES_A_ROW) / 1e6)} ميغابايت. بهذا المعدل: نحو ${month.toFixed(1)} غيغابايت في الشهر من ${ALLOWANCE_GB}.`);
  for (const c of clients) lines.push(`  ${c.name}: ${number(c.rows)} صف في ${number(c.requests)} طلب`);
  if (month < WARN_AT) return end(true);
  if (month < FAIL_AT) return end(true, `::warning::الاستهلاك قريب من الحد: نحو ${month.toFixed(1)} من ${ALLOWANCE_GB} غيغابايت في الشهر (تقدير). الأكثر قراءة: ${clients[0].name}.`);
  return end(false, `::error::الاستهلاك مرتفع: نحو ${month.toFixed(1)} غيغابايت في الشهر من ${ALLOWANCE_GB} (تقدير). إن استمر فقد تتوقف قاعدة البيانات قبل نهاية الشهر. الأكثر قراءة: ${clients[0].name}. راجع صفحة Usage في Supabase.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { ok, lines } = await watch({ token: process.env.SUPABASE_LOGS_TOKEN || '' });
  for (const line of lines) console.log(line);
  if (!ok) process.exitCode = 1;
}
