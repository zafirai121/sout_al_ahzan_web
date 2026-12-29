// What the site's edge pages need of the library, made ready beside the apps'
// files (cloudflare/library_snapshot.js) by the same job, from the same rows:
// so a visit of a search engine to the sitemap, a reciter's page or a track's
// asks the database for no list, and still finds the page while it refuses.
//
//   library/v1/pages.json              the index: where each part is, and when
//                                      its rows were last found right
//   library/v1/pages-<sha16>.json      the parts one after another, each JSON of
//                                      its own, read by its place in the file (a
//                                      few KB) and never whole: each reciter with
//                                      their tracks; the tracks' rows, a hundred
//                                      a part; the newest track of each release
//   library/v1/sitemap-<sha16>.xml     the sitemap as it is served
//
// The apps read none of these, and their own pointer (latest.json) knows
// nothing of them. A page reads the files when they were checked within the
// day; otherwise the database first, and the files however old when it fails.
// (tests: scripts/site/ready_pages.test.mjs)
import {
  APPS_TRUST_MS, MAX_FILE_BYTES, MIN_TRACKS, PREFIX, fileName, isSha, pick, sha256Hex,
} from './library_snapshot.js';
import { NEWEST_COLUMNS } from './new-releases.js';
import { sitemapXml } from './sitemap.js';

export const PAGES_KEY = `${PREFIX}pages.json`;
const ROWS_A_PART = 100;
// A track's own row for its page: all it shows but the words, the occasion, the year and the place
const ROW = ['id', 'title', 'reciter_name', 'reciter_id', 'image_url', 'category', 'duration', 'created_at', 'album'];
const IN_A_LIST = ['id', 'title', 'album', 'listen_count'];
const NEWEST = NEWEST_COLUMNS.split(',');

/**
 * The files and their index, from the rows written for the apps (newest first)
 * and when each was added ([created]: { tracks, reciters }, Maps by id; what
 * they lack is not known).
 */
export async function makePages({ tracks, reciters, created, contentHash, checkedAt }) {
  const oldestFirst = [...tracks].reverse().map((t) => ({ ...t, created_at: created?.tracks.get(t.id) ?? null }));
  const encoder = new TextEncoder();
  const parts = [];
  let bytes = 0;
  const put = (value) => {
    const part = encoder.encode(JSON.stringify(value));
    const at = [bytes, part.length];
    parts.push(part);
    bytes += part.length;
    return at;
  };

  const byReciter = Map.groupBy(oldestFirst, (t) => t.reciter_id);
  const index = { version: 1, checked_at: checkedAt, content_hash: contentHash, count: tracks.length, reciters: {}, tracks: [], newest: [] };
  for (const r of reciters) {
    index.reciters[r.id] = put({ ...r, tracks: (byReciter.get(r.id) ?? []).map((t) => pick(t, IN_A_LIST)) });
  }
  for (let i = 0; i < oldestFirst.length; i += ROWS_A_PART) {
    const rows = oldestFirst.slice(i, i + ROWS_A_PART).map((t) => pick(t, ROW));
    index.tracks.push([rows[0].id, rows.at(-1).id, ...put(rows)]);
  }
  // The newest track of each reciter's each release: all the home's cards are worked out from (cloudflare/new-releases.js)
  const releases = new Map();
  for (const t of tracks) {
    const release = `${t.reciter_id}\u0001${(t.album ?? '').trim()}`;
    if (!releases.has(release)) releases.set(release, pick(t, NEWEST));
  }
  index.newest = put([...releases.values()]);

  const pages = new Uint8Array(bytes);
  let at = 0;
  for (const part of parts) { pages.set(part, at); at += part.length; }
  const datedReciters = reciters.map((r) => ({ ...r, created_at: created?.reciters.get(r.id) ?? null }));
  const files = [];
  for (const [kind, body] of [['pages', pages], ['sitemap', encoder.encode(sitemapXml(oldestFirst.filter((t) => t.file_url), datedReciters))]]) {
    const sha = await sha256Hex(body);
    index[kind] = { sha256: sha, bytes: body.length };
    files.push({ name: fileName(kind, sha), body, sha });
  }
  return { index, files };
}

const isDate = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

/** Why an index sent by the job can't be put in place, or null: its shape, its dates, and every part inside its file. */
export function checkPages(index, now = Date.now()) {
  if (!index || typeof index !== 'object') return 'pages: not an object';
  if (index.version !== 1) return 'pages: version';
  if (!isDate(index.checked_at) || Date.parse(index.checked_at) > now + 5 * 60 * 1000) return 'pages: checked_at';
  if (!isSha(index.content_hash)) return 'pages: content_hash';
  for (const kind of ['pages', 'sitemap']) {
    const f = index[kind];
    if (!isSha(f?.sha256) || !Number.isInteger(f.bytes) || f.bytes < 2 || f.bytes > MAX_FILE_BYTES) return `pages: ${kind}`;
  }
  const inside = (at) => Array.isArray(at) && at.length === 2 && at.every(Number.isInteger)
    && at[0] >= 0 && at[1] > 0 && at[0] + at[1] <= index.pages.bytes;
  if (!index.reciters || typeof index.reciters !== 'object' || !Object.entries(index.reciters).every(([id, at]) => /^\d+$/.test(id) && inside(at))) return 'pages: reciters';
  if (!Number.isInteger(index.count) || index.count < MIN_TRACKS || !Array.isArray(index.tracks)
    || !index.tracks.every((t) => Array.isArray(t) && t.length === 4 && Number.isInteger(t[0]) && t[1] >= t[0] && inside(t.slice(2)))) return 'pages: tracks';
  if (!inside(index.newest)) return 'pages: newest';
  return null;
}

/** Only the index's own fields */
export const cleanPages = (index) => ({
  version: 1,
  checked_at: index.checked_at,
  content_hash: index.content_hash,
  count: index.count,
  pages: { sha256: index.pages.sha256, bytes: index.pages.bytes },
  sitemap: { sha256: index.sitemap.sha256, bytes: index.sitemap.bytes },
  newest: index.newest,
  tracks: index.tracks,
  reciters: index.reciters,
});

/**
 * The ready files as a page reads them from the bucket, or null when there are
 * none: { fresh, reciter(id), track(id), newest(), sitemap() }, each null when
 * the files don't have it. A failure to read is "not had" too, never thrown.
 */
export async function readyPages(env, now = Date.now()) {
  const had = async (read) => {
    try { return (await read()) ?? null; } catch (err) {
      console.error('ready pages: not read', err?.message || err);
      return null;
    }
  };
  const index = await had(async () => (await env?.R2?.get(PAGES_KEY))?.json());
  if (index?.version !== 1) return null;
  const part = async ([offset, length]) =>
    (await env.R2.get(PREFIX + fileName('pages', index.pages.sha256), { range: { offset, length } }))?.json();
  return {
    fresh: now - Date.parse(index.checked_at) < APPS_TRUST_MS,
    reciter: (id) => had(async () => {
      const at = index.reciters[Number(id)];
      return at && part(at);
    }),
    track: (id) => had(async () => {
      const n = Number(id);
      const at = index.tracks.find(([first, last]) => first <= n && n <= last);
      return at && (await part(at.slice(2)))?.find((t) => t.id === n);
    }),
    newest: () => had(() => part(index.newest)),
    sitemap: () => had(async () => (await env.R2.get(PREFIX + fileName('sitemap', index.sitemap.sha256)))?.body),
  };
}
