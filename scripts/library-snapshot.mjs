// Makes the library's files on soutalahzan.com (cloudflare/library_snapshot.js)
// from the database, when they need it: run every ten minutes by
// .github/workflows/library-snapshot.yml.
//
//  1. Asks the site for the current pointer and the site's last change.
//  2. Probes the database (two counts, a few bytes): tracks removed or hidden
//     among those the files hold, and tracks added since.
//  3. Reads the library again only when the files are three hours old, the
//     site changed a track or reciter since, a track went, or many were added.
//  4. Checks what it read (as many tracks as the database counts, not far
//     fewer than before, only the allowed columns, …) and only then uploads the
//     files (R2 checks their SHA-256) and moves the pointer. Anything wrong:
//     the previous files stay, and the run says why.
//
// It reads with the publishable key, so only what anyone may read goes in.
// It prints counts, sizes and hashes only.
//
// FORCE=true: read and write whatever the counts (after a large deletion that
// was meant). DRY_RUN=<dir>: read and check, write the files into <dir>, and
// send nothing anywhere (no token needed).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { SUPABASE_URL, SUPABASE_KEY as KEY } from '../cloudflare/seo.js';
import {
  TRACK_COLUMNS, RECITER_COLUMNS, pick, sha256Hex, contentHash, checkTracks, checkReciters,
  decide, keepsFiles, fileName, fileUrl,
} from '../cloudflare/library_snapshot.js';

const SITE = process.env.SITE || 'https://web.soutalahzan.com';
const AUDIENCE = 'soutalahzan-library-snapshot';
const PAGE = 1000;

/** A failure worth a red run (a check refused, the site said no), not a passing outage. */
export class Refused extends Error {}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch() tried again on a dropped connection or a 5xx, three times. */
async function patient(url, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status < 500 || attempt === 3) return res;
    } catch (err) {
      if (attempt === 3) throw err;
    }
    await wait(attempt * 5000);
  }
}

// ── The database ──────────────────────────────────────────────────────────

/** GET /rest/v1/[path] with the publishable key: the rows, and the count when asked. */
export function supabase(fetcher = patient) {
  return async (path, { count = false } = {}) => {
    const res = await fetcher(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: KEY, authorization: `Bearer ${KEY}`, ...(count && { prefer: 'count=exact' }) },
    });
    if (!res.ok) throw new Error(`database: ${res.status} for ${path.split('?')[0]}`);
    const rows = await res.json();
    const total = count ? Number(res.headers.get('content-range')?.split('/')[1]) : null;
    return { rows, total };
  };
}

const counted = async (get, path) => {
  const { total } = await get(`${path}&limit=1`, { count: true });
  if (!Number.isInteger(total)) throw new Error('database: no count');
  return total;
};

/**
 * Every public track, newest first, a thousand at a time from the last id
 * read (a track added meanwhile can't shift the pages), and how many the
 * database counts up to the newest one read.
 */
export async function readTracks(get) {
  const rows = [];
  let before = null;
  for (;;) {
    const { rows: page } = await get(`audio_library?select=${TRACK_COLUMNS.join(',')}&order=id.desc&limit=${PAGE}${before ? `&id=lt.${before}` : ''}`);
    rows.push(...page.map((r) => pick(r, TRACK_COLUMNS)));
    if (page.length < PAGE) break;
    before = page[page.length - 1].id;
  }
  const expected = rows.length ? await counted(get, `audio_library?select=id&id=lte.${rows[0].id}`) : 0;
  return { rows, expected };
}

export async function readReciters(get) {
  const rows = [];
  let after = 0;
  for (;;) {
    const { rows: page } = await get(`reciters?select=${RECITER_COLUMNS.join(',')}&order=id.asc&limit=${PAGE}&id=gt.${after}`);
    rows.push(...page.map((r) => pick(r, RECITER_COLUMNS)));
    if (page.length < PAGE) return rows;
    after = page[page.length - 1].id;
  }
}

/** { kept, added } against the tracks up to [maxId] (see decide). */
export async function probe(get, maxId) {
  const [kept, added] = await Promise.all([
    counted(get, `audio_library?select=id&id=lte.${maxId}`),
    counted(get, `audio_library?select=id&id=gt.${maxId}`),
  ]);
  return { kept, added };
}

// ── The site ──────────────────────────────────────────────────────────────

// GitHub's token lasts minutes: a fresh one every three
let token = '';
let tokenAt = 0;
async function bearer() {
  if (token && Date.now() - tokenAt < 3 * 60 * 1000) return token;
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: auth } = process.env;
  if (!url || !auth) throw new Refused('no GitHub OIDC token (id-token: write needed)');
  const res = await fetch(`${url}&audience=${AUDIENCE}`, { headers: { authorization: `bearer ${auth}` } });
  if (!res.ok) throw new Error(`OIDC token: ${res.status}`);
  token = (await res.json()).value;
  tokenAt = Date.now();
  return token;
}

async function site(method, query = '', { body, headers = {} } = {}) {
  const res = await patient(`${SITE}/api/library-snapshot${query}`, {
    method,
    headers: { authorization: `Bearer ${await bearer()}`, ...headers },
    body,
  });
  const text = await res.text();
  let answer = null;
  try { answer = JSON.parse(text); } catch { /* not JSON: not deployed yet, or down */ }
  if (res.ok && answer) return answer;
  if (res.status >= 400 && res.status < 500 && answer?.error) throw new Refused(`site: ${res.status} ${answer.error}`);
  throw new Error(`site: ${res.status} ${text.slice(0, 120)}`);
}

// Pushed with this script: the site's endpoint answers once Cloudflare has deployed it
async function current() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await site('GET');
    } catch (err) {
      if (err instanceof Refused || process.env.GITHUB_EVENT_NAME !== 'push' || attempt >= 20) throw err;
      console.log(`site not ready (${err.message}), again in 30 s`);
      await wait(30000);
    }
  }
}

// ── The run ───────────────────────────────────────────────────────────────

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

/**
 * Reads the library and checks it; one more reading when the database's count
 * moved while it was read (a track removed meanwhile).
 */
export async function readChecked(get, previous, force, pause = 10000) {
  for (let attempt = 1; ; attempt++) {
    const [{ rows: tracks, expected }, reciters] = await Promise.all([readTracks(get), readReciters(get)]);
    const problem = checkTracks(tracks, { expected, previousCount: previous?.tracks?.count || 0, force })
      || checkReciters(reciters, { previousCount: previous?.reciters?.count || 0, force });
    if (!problem) return { tracks, reciters };
    if (attempt === 2 || tracks.length === expected) throw new Refused(problem);
    console.log(`${problem}; reading again`);
    await wait(pause);
  }
}

export async function run({ force = false, dryRun = '', now = Date.now, get = supabase() } = {}) {
  const state = dryRun ? { pointer: null, changed_at: null } : await current();
  const pointer = state.pointer;
  let probed = null;
  if (pointer && !force) probed = await probe(get, pointer.tracks.max_id).catch(() => null);
  const decision = decide({ pointer, probe: probed, changedAt: state.changed_at, now: now(), force });
  console.log(`files: ${pointer ? `${pointer.tracks.count} tracks, read ${pointer.generated_at}, checked ${pointer.checked_at}` : 'none yet'}`);
  console.log(`decision: ${decision.rebuild ? 'read again' : 'keep'} (${decision.reason})`);
  if (!decision.rebuild) return { rebuilt: false, reason: decision.reason };

  const startedAt = new Date(now()).toISOString();
  const { tracks, reciters } = await readChecked(get, pointer, force);
  const hash = await contentHash(tracks, reciters);
  console.log(`read: ${tracks.length} tracks (newest ${tracks[0].id}), ${reciters.length} reciters`);

  if (!dryRun && keepsFiles(pointer, hash, now())) {
    const answer = await site('POST', '', { body: JSON.stringify({ pointer: { ...pointer, checked_at: startedAt }, force }), headers: { 'content-type': 'application/json' } });
    console.log(`unchanged but for listen counts: the same files, checked now (${answer.tracks} tracks)`);
    return { rebuilt: false, reason: 'checked' };
  }

  const files = {};
  for (const [kind, rows] of [['tracks', tracks], ['reciters', reciters]]) {
    const body = Buffer.from(JSON.stringify(rows));
    const sha = await sha256Hex(body);
    files[kind] = { name: fileName(kind, sha), body, sha, count: rows.length };
    console.log(`${kind}: ${files[kind].name}, ${mb(body.length)} (${mb(gzipSync(body).length)} compressed)`);
  }
  const next = {
    version: 1,
    generated_at: startedAt,
    checked_at: startedAt,
    content_hash: hash,
    tracks: { url: fileUrl(files.tracks.name), sha256: files.tracks.sha, count: tracks.length, max_id: tracks[0].id, bytes: files.tracks.body.length },
    reciters: { url: fileUrl(files.reciters.name), sha256: files.reciters.sha, count: reciters.length, bytes: files.reciters.body.length },
  };

  if (dryRun) {
    mkdirSync(dryRun, { recursive: true });
    for (const f of Object.values(files)) writeFileSync(join(dryRun, f.name), f.body);
    writeFileSync(join(dryRun, 'latest.json'), JSON.stringify(next, null, 2));
    console.log(`dry run: written into ${dryRun}, nothing sent`);
    return { rebuilt: true, pointer: next };
  }

  for (const f of Object.values(files)) {
    const answer = await site('PUT', `?name=${f.name}`, { body: f.body, headers: { 'content-type': 'application/json', 'x-content-sha256': f.sha } });
    console.log(`${f.name}: ${answer.stored ? 'uploaded' : 'already there'}`);
  }
  const answer = await site('POST', '', { body: JSON.stringify({ pointer: next, force }), headers: { 'content-type': 'application/json' } });
  console.log(`pointer moved: ${answer.tracks} tracks, ${answer.reciters} reciters; ${answer.removed} old files removed`);
  return { rebuilt: true, pointer: next };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  run({ force: process.env.FORCE === 'true', dryRun: process.env.DRY_RUN || '' }).catch((err) => {
    if (err instanceof Refused) {
      console.log(`::error::${err.message}`);
      process.exit(1);
    }
    // The database or the site down a moment: the next run tries again (no failure mail every ten minutes)
    console.log(`::warning::${err.message}`);
  });
}
