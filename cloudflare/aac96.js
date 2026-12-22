// The AAC 96 copies of the library's MP3s (scripts/audio/aac96.py makes them,
// the "AAC 96" workflow uploads them through /api/admin/audio): each X.mp3
// gets X.m4a beside it, in the same folder under the same name; once the copy
// is checked, the track's file_url moves to it. The MP3 stays where it was
// for a while, so the change can be undone at once, and the copy and its MP3
// count as one file for whatever deletes or adds files by what the tracks
// point to (scripts/library.mjs, /api/admin/delete-track).
// (tests: scripts/site/aac96.test.mjs)

export const OWN = 'https://soutalahzan.com/';
export const AAC_TYPE = 'audio/mp4';
// A Pages Function takes a body of 100 MB at most; the library's longest
// track to convert makes about 54 MB
export const MAX_AAC_BYTES = 95 * 1024 * 1024;
// Written in each copy's custom metadata (the workflow's own mark)
export const MADE_BY = 'aac96';

const PAIR = /^(.+)\.(mp3|m4a)$/i;

/** X.mp3 → X.m4a (the copy's key), whatever the case of ".mp3"; null for anything else. */
export function copyKeyOf(mp3Key) {
  const m = typeof mp3Key === 'string' && PAIR.exec(mp3Key);
  return m && m[2].toLowerCase() === 'mp3' ? `${m[1]}.m4a` : null;
}

/**
 * The keys that make one file with [key]: X.mp3 and X.m4a are a pair (the
 * copy and the MP3 it came from), so a track pointing to one keeps the other
 * too. ".MP3" in capitals is listed as well for a copy, whose MP3's case is
 * not in its name.
 */
export function pairedKeys(key) {
  const m = typeof key === 'string' && PAIR.exec(key);
  if (!m) return [];
  return m[2].toLowerCase() === 'mp3' ? [`${m[1]}.m4a`] : [`${m[1]}.mp3`, `${m[1]}.MP3`];
}

/** [used] (a Set of the bucket's keys the database points to) with the other half of each pair added. */
export function withPairs(used) {
  const all = new Set(used);
  for (const key of used) for (const other of pairedKeys(key)) all.add(other);
  return all;
}

/**
 * The address the track gets once its copy is there: its own address with
 * ".mp3" at the end made ".m4a" (written the way it was: encoded or not), so
 * the way back is exact. null for one not on our storage, not an MP3, or with
 * a query or fragment.
 */
export function copyUrlOf(fileUrl) {
  if (typeof fileUrl !== 'string' || !fileUrl.startsWith(OWN)) return null;
  let url;
  try { url = new URL(fileUrl); } catch { return null; }
  if (url.search || url.hash || fileUrl.includes('?') || fileUrl.includes('#')) return null;
  if (!/\.mp3$/i.test(fileUrl)) return null;
  return `${fileUrl.slice(0, -4)}.m4a`;
}

/** The address a copy's track had before, from the copy's address and its MP3's key (its ".mp3" as it was). */
export function sourceUrlOf(copyUrl, mp3Key) {
  if (typeof copyUrl !== 'string' || !/\.m4a$/.test(copyUrl) || !copyKeyOf(mp3Key)) return null;
  return `${copyUrl.slice(0, -4)}${mp3Key.slice(-4)}`;
}

/** The key of an address on our storage (decoded), or null. */
export function keyOfUrl(link) {
  if (typeof link !== 'string' || !link.startsWith(OWN)) return null;
  try {
    const url = new URL(link);
    if (url.hostname !== 'soutalahzan.com' || url.search || url.hash) return null;
    const key = decodeURIComponent(url.pathname.slice(1));
    if (!key || key.split('/').some((part) => part === '..' || part === '.' || part === '')) return null;
    return key;
  } catch {
    return null;
  }
}

/** The type of the MP4 box whose 8-byte header is at the start of [bytes], with its size; null if not one. */
export function boxAt(bytes) {
  if (!bytes || bytes.length < 8) return null;
  const size = ((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3];
  const type = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (!/^[a-z0-9 ]{4}$/i.test(type)) return null;
  return { type, size };
}

/**
 * Whether an MP4 has its index (moov) before its audio (mdat), "+faststart":
 * the boxes at its start read one header at a time with [readAt](offset) →
 * the 16 bytes there (or fewer at the end). ftyp first, then moov, maybe after
 * a free or skip box.
 */
export async function moovFirst(readAt) {
  let offset = 0;
  for (let i = 0; i < 4; i++) {
    const box = boxAt(await readAt(offset));
    if (!box) return false;
    if (i === 0 && box.type !== 'ftyp') return false;
    if (box.type === 'moov') return true;
    if (box.type === 'mdat') return false;
    if (i > 0 && box.type !== 'free' && box.type !== 'skip') return false;
    if (box.size < 8) return false; // 0 (to the end) or 1 (a 64-bit size) are not what comes before moov here
    offset += box.size;
  }
  return false;
}

/** An ETag as R2 and HTTP give it, without quotes or a weak mark. */
export const bareEtag = (etag) => String(etag || '').replace(/^W\//, '').replace(/"/g, '');

/** Whether the object R2 gave as [head] is the workflow's copy of [mp3Key]. */
export const isCopyOf = (head, mp3Key) => Boolean(head && head.customMetadata?.by === MADE_BY && head.customMetadata?.source === mp3Key);

/**
 * The other half of [key]'s pair when it is one of the workflow's (its copy for
 * an MP3, its MP3 for a copy) and is in the bucket: what goes with [key] when
 * the track's file is deleted. [] for anything else, a file uploaded as M4A included.
 */
export async function pairToRemove(r2, key) {
  if (/\.m4a$/i.test(key || '')) {
    const head = await r2.head(key);
    const source = head?.customMetadata?.by === MADE_BY ? head.customMetadata.source : null;
    return source && copyKeyOf(source) === key && (await r2.head(source)) ? [source] : [];
  }
  const copy = copyKeyOf(key);
  if (!copy) return [];
  return isCopyOf(await r2.head(copy), key) ? [copy] : [];
}
