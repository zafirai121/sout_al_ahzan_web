// The library as files on soutalahzan.com, read by the apps instead of the
// database's sixteen pages of a thousand tracks each time they open.
//
//   library/v1/latest.json             the pointer: which files are current,
//                                      their SHA-256, counts and dates (a few
//                                      hundred bytes; cached a minute)
//   library/v1/tracks-<sha16>.json     every public track, only the columns the
//                                      apps show, play and search by (a JSON
//                                      array, as the database answers)
//   library/v1/reciters-<sha16>.json   the reciters' id, name and picture
//
// A file's name carries the start of its own SHA-256, so it never changes once
// written: Cloudflare and the apps may keep it for good, and an app downloads
// it again only when the pointer names another one. The apps fetch the pointer
// with a five-minute bucket in its address (?t=…), so Cloudflare's copy of it
// is never older than that.
//
// scripts/library-snapshot.mjs (run every ten minutes by
// .github/workflows/library-snapshot.yml) reads the database, checks what it
// read and uploads the files through functions/api/library-snapshot.js, which
// checks them again and only then moves the pointer. The previous files stay
// as they were whenever anything fails.
//
// The site's own changes to tracks and reciters leave a mark
// (library/v1/changed.json, see db() in server-api.js), so the next run reads
// the library again; tracks added straight into the database are seen by
// their ids, and everything else by the full reading every few hours.
//
// Beside them, the same job writes what the site's own edge pages need
// (cloudflare/ready_pages.js): files of the same kind, under an index of their own.
//
// Each time the pointer moves, the bucket keeps only the newest three of each
// file (the ones the current and previous pointers name always among them) and
// removes the rest, so old versions never pile up.
// (tests: scripts/site/library_snapshot.test.mjs)

export const PUBLIC_BASE = 'https://soutalahzan.com/';
export const PREFIX = 'library/v1/';
export const POINTER_KEY = `${PREFIX}latest.json`;
export const CHANGED_KEY = `${PREFIX}changed.json`;
export const POINTER_URL = `${PUBLIC_BASE}${POINTER_KEY}`;

// The only columns written. Never the words (lyrics, synced_lyrics, …) or anything else.
export const TRACK_COLUMNS = ['id', 'title', 'file_name', 'reciter_name', 'reciter_id', 'image_url', 'file_url', 'category', 'duration', 'listen_count', 'user_id', 'album'];
export const RECITER_COLUMNS = ['id', 'name', 'image_url'];

export const MIN_TRACKS = 1000; // fewer than this is a failed reading, never a library
export const KEEP_RATIO = 0.9; // a new file with fewer than 90% of the tracks before is refused (unless forced)
export const REFRESH_MS = 3 * 60 * 60 * 1000; // read in full at least this often (listen counts, edits made elsewhere)
export const NEW_BEFORE_REBUILD = 200; // the apps ask the database for tracks added since; read again before there are many
export const APPS_TRUST_MS = 24 * 60 * 60 * 1000; // a pointer not checked for this long: the apps read the database instead
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const KEEP_VERSIONS = 3; // of each file, the newest kept in the bucket; the rest are removed

export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const POINTER_CACHE = 'public, max-age=60';
export const JSON_TYPE = 'application/json; charset=utf-8';
export const XML_TYPE = 'application/xml; charset=utf-8';

const FILE_NAME = /^(?:(tracks|reciters|pages)-([0-9a-f]{16})\.json|(sitemap)-([0-9a-f]{16})\.xml)$/;
const SHA = /^[0-9a-f]{64}$/;
export const isSha = (v) => typeof v === 'string' && SHA.test(v);

export const fileName = (kind, sha) => `${kind}-${sha.slice(0, 16)}.${kind === 'sitemap' ? 'xml' : 'json'}`;
export const fileUrl = (name) => `${PUBLIC_BASE}${PREFIX}${name}`;

/** { kind, prefix } for a file's name as written here, otherwise null. */
export function parseFileName(name) {
  const m = FILE_NAME.exec(String(name || ''));
  return m ? { kind: m[1] ?? m[3], prefix: m[2] ?? m[4] } : null;
}

/**
 * The keys of the files to remove from the bucket's [objects] ({ key, uploaded }):
 * of each kind all but [keep], the files [pointers] name (the current one first)
 * always among those kept, then the newest. Nothing else in the bucket is touched.
 * [kinds]: the files the pointers are of.
 */
export function oldFiles(objects, pointers, keep = KEEP_VERSIONS, kinds = ['tracks', 'reciters']) {
  const named = [];
  for (const p of pointers) for (const kind of kinds) if (isSha(p?.[kind]?.sha256)) named.push(fileName(kind, p[kind].sha256));
  const rank = (name) => (named.includes(name) ? named.indexOf(name) : named.length);
  const remove = [];
  for (const kind of kinds) {
    const files = objects
      .filter((o) => typeof o?.key === 'string' && o.key.startsWith(PREFIX) && parseFileName(o.key.slice(PREFIX.length))?.kind === kind)
      .map((o) => ({ key: o.key, name: o.key.slice(PREFIX.length), at: o.uploaded instanceof Date ? o.uploaded.getTime() : 0 }));
    files.sort((a, b) => rank(a.name) - rank(b.name) || b.at - a.at);
    remove.push(...files.slice(Math.max(keep, 1)).map((f) => f.key));
  }
  return remove;
}

/** The row with only [columns], in their order (a column the row lacks is left out). */
export function pick(row, columns) {
  const out = {};
  for (const c of columns) if (Object.hasOwn(row, c)) out[c] = row[c];
  return out;
}

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * What decides whether new files are written: the tracks without their
 * listen counts, and the reciters. Counts alone change every minute; they are
 * brought up to date with the full reading every REFRESH_MS.
 */
export function contentHash(tracks, reciters) {
  const withoutCounts = tracks.map((t) => {
    const rest = { ...t };
    delete rest.listen_count;
    return rest;
  });
  return sha256Hex(JSON.stringify([withoutCounts, reciters]));
}

const isId = (v) => Number.isInteger(v) && v > 0;
const isHttps = (v) => typeof v === 'string' && v.startsWith('https://');

/**
 * Why the tracks read can't be written (a reason for the workflow's log), or
 * null when they can: as many as the database counted, at
 * least MIN_TRACKS, not far fewer than before, each with its own id, newest
 * first, only TRACK_COLUMNS, and (nearly) all with a file to play.
 */
export function checkTracks(rows, { expected, previousCount = 0, force = false } = {}) {
  if (!Array.isArray(rows)) return 'tracks: not a list';
  if (Number.isInteger(expected) && rows.length !== expected) return `tracks: read ${rows.length}, the database counts ${expected}`;
  if (rows.length < MIN_TRACKS) return `tracks: only ${rows.length} (at least ${MIN_TRACKS})`;
  if (!force && previousCount > 0 && rows.length < Math.floor(previousCount * KEEP_RATIO)) {
    return `tracks: ${rows.length} against ${previousCount} before (more than ${Math.round((1 - KEEP_RATIO) * 100)}% fewer; run by hand with force if that is meant)`;
  }
  const allowed = new Set(TRACK_COLUMNS);
  let last = Infinity;
  let playable = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return 'tracks: a row is not an object';
    for (const key of Object.keys(row)) if (!allowed.has(key)) return `tracks: column ${key} is not to be written`;
    if (!isId(row.id)) return `tracks: a row has no id`;
    if (row.id >= last) return `tracks: id ${row.id} out of order or twice`;
    last = row.id;
    if (isHttps(row.file_url)) playable++;
  }
  if (playable < rows.length * 0.99) return `tracks: only ${playable} of ${rows.length} have a file to play`;
  return null;
}

/** Why the reciters read can't be written, or null when they can. */
export function checkReciters(rows, { previousCount = 0, force = false } = {}) {
  if (!Array.isArray(rows)) return 'reciters: not a list';
  if (rows.length < 1) return 'reciters: none';
  if (!force && previousCount > 0 && rows.length < Math.floor(previousCount * KEEP_RATIO)) {
    return `reciters: ${rows.length} against ${previousCount} before`;
  }
  const allowed = new Set(RECITER_COLUMNS);
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return 'reciters: a row is not an object';
    for (const key of Object.keys(row)) if (!allowed.has(key)) return `reciters: column ${key} is not to be written`;
    if (!isId(row.id) || seen.has(row.id)) return 'reciters: a row without its own id';
    if (typeof row.name !== 'string' || !row.name.trim()) return `reciters: ${row.id} has no name`;
    seen.add(row.id);
  }
  return null;
}

/**
 * Whether the run reads the library again: { rebuild, reason }.
 * [pointer]: the current one (null: none yet). Its generated_at is when its
 * files' rows were read; its checked_at when a full reading last found them
 * still right (the reading's start). [probe]: from the database, { kept }
 * the tracks still there among those its file holds (id ≤ its max_id),
 * { added } those after them. [changedAt]: when the site last changed a
 * track or reciter (null: never).
 */
export function decide({ pointer, probe, changedAt = null, now = Date.now(), force = false }) {
  if (force) return { rebuild: true, reason: 'forced' };
  if (!pointer) return { rebuild: true, reason: 'no file yet' };
  const filesAt = Date.parse(pointer.generated_at);
  if (!Number.isFinite(filesAt) || now - filesAt >= REFRESH_MS) return { rebuild: true, reason: 'due' };
  const checkedAt = Date.parse(pointer.checked_at);
  if (!Number.isFinite(checkedAt) || (changedAt && Date.parse(changedAt) >= checkedAt)) return { rebuild: true, reason: 'changed on the site' };
  if (!probe) return { rebuild: true, reason: 'database not probed' };
  if (probe.kept !== pointer.tracks.count) return { rebuild: true, reason: `tracks removed or hidden (${pointer.tracks.count} → ${probe.kept})` };
  if (probe.added >= NEW_BEFORE_REBUILD) return { rebuild: true, reason: `${probe.added} tracks added` };
  return { rebuild: false, reason: probe.added ? `${probe.added} added (the apps ask for them)` : 'up to date' };
}

/**
 * Whether a full reading keeps the current files (only checked_at moves on):
 * nothing but listen counts changed, and they are not due yet. Otherwise new
 * files are written, and the apps download them once.
 */
export function keepsFiles(pointer, hash, now = Date.now()) {
  if (!pointer || pointer.content_hash !== hash) return false;
  const filesAt = Date.parse(pointer.generated_at);
  return Number.isFinite(filesAt) && now - filesAt < REFRESH_MS;
}

const isDate = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * Why a pointer sent by the workflow can't be put in place, or null: its
 * shape, its files' names (under PREFIX, carrying their SHA-256), dates not in
 * the future, and the same floor as checkTracks against the [previous] one.
 */
export function checkPointer(pointer, previous, { force = false, now = Date.now() } = {}) {
  if (!pointer || typeof pointer !== 'object') return 'pointer: not an object';
  if (pointer.version !== 1) return 'pointer: version';
  for (const key of ['generated_at', 'checked_at']) {
    if (!isDate(pointer[key])) return `pointer: ${key}`;
    if (Date.parse(pointer[key]) > now + 5 * 60 * 1000) return `pointer: ${key} in the future`;
  }
  if (!SHA.test(pointer.content_hash || '')) return 'pointer: content_hash';
  for (const kind of ['tracks', 'reciters']) {
    const f = pointer[kind];
    if (!f || typeof f !== 'object') return `pointer: ${kind}`;
    if (!SHA.test(f.sha256 || '')) return `pointer: ${kind}.sha256`;
    if (f.url !== fileUrl(fileName(kind, f.sha256))) return `pointer: ${kind}.url`;
    if (!Number.isInteger(f.count) || f.count < 1) return `pointer: ${kind}.count`;
    if (!Number.isInteger(f.bytes) || f.bytes < 2 || f.bytes > MAX_FILE_BYTES) return `pointer: ${kind}.bytes`;
  }
  if (!isId(pointer.tracks.max_id)) return 'pointer: tracks.max_id';
  if (pointer.tracks.count < MIN_TRACKS) return `pointer: only ${pointer.tracks.count} tracks`;
  const before = previous?.tracks?.count || 0;
  if (!force && before > 0 && pointer.tracks.count < Math.floor(before * KEEP_RATIO)) return `pointer: ${pointer.tracks.count} tracks against ${before} before`;
  return null;
}

// A write to these tables that touches one of these columns changes the files
const WATCHED = { audio_library: new Set(TRACK_COLUMNS), reciters: new Set(RECITER_COLUMNS) };

/**
 * Whether a request to Supabase REST ([path], fetch's [init]) changes what
 * the files hold: adding or removing tracks or reciters, or changing one of
 * the columns written (the words of a poem, say, do not).
 */
export function changesLibrary(path, init = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return false;
  const table = String(path).split(/[?/]/)[0];
  const columns = WATCHED[table];
  if (!columns) return false;
  if (method !== 'PATCH') return true;
  try {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    return Object.keys(body || {}).some((k) => columns.has(k));
  } catch {
    return true;
  }
}

/** Leaves the mark for the next run; a failure here never fails the change itself. */
export async function markLibraryChanged(env, now = new Date()) {
  try {
    await env?.R2?.put(CHANGED_KEY, JSON.stringify({ at: now.toISOString() }), {
      httpMetadata: { contentType: JSON_TYPE, cacheControl: 'no-store' },
    });
  } catch (err) {
    console.error('library snapshot: could not mark the change', err?.message || err);
  }
}
