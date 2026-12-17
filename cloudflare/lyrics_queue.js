// The tracks the admin sent to Gemini from the studio (/studio) to be timed in
// the background, so the admin need not wait on each: an empty key per track,
// lyrics/queue/<id>, in the R2 bucket, with how it stands in its custom
// metadata (nothing in it but the state, when it was sent, the tries and how
// many lines came back). functions/api/lyrics-queue.js (the admin) sends,
// lists and takes them off; functions/api/lyrics-queue-run.js (this
// repository's workflow, .github/workflows/lyrics-queue.yml, every 10 minutes)
// times the waiting ones, the first sent first.
//
//   waiting  sent, not timed yet
//   done     timed by Gemini: waiting for the admin to look the lines over
//   failed   not timed: error says why (failed, busy, too-long, words, file, unavailable)
//
// (tests: scripts/site/lyrics_queue.test.mjs)

export const QUEUE_PREFIX = 'lyrics/queue/';
/** Times Gemini may be busy for one track before it is said to have failed */
export const QUEUE_TRIES = 3;
export const QUEUE_STATES = ['waiting', 'done', 'failed'];

const keyOf = (id) => `${QUEUE_PREFIX}${id}`;

/** { id, state, at, tries, error?, lines? } for one listed (or head) object */
function entryOf(object) {
  const meta = object.customMetadata || {};
  const entry = {
    id: object.key.slice(QUEUE_PREFIX.length),
    state: QUEUE_STATES.includes(meta.state) ? meta.state : 'waiting',
    at: meta.at || (object.uploaded ? new Date(object.uploaded).toISOString() : ''),
    tries: Number(meta.tries) || 0,
  };
  if (meta.error) entry.error = meta.error;
  if (meta.lines) entry.lines = Number(meta.lines);
  return entry;
}

/** Every entry, the first sent first */
export async function readQueue(r2) {
  const entries = [];
  let cursor;
  do {
    const page = await r2.list({ prefix: QUEUE_PREFIX, cursor, limit: 1000, include: ['customMetadata'] });
    for (const object of page.objects) entries.push(entryOf(object));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return entries.sort((a, b) => a.at.localeCompare(b.at) || Number(a.id) - Number(b.id));
}

/** Track [id]'s entry, or null when it is not in the queue */
export async function readEntry(r2, id) {
  const object = await r2.head(keyOf(id));
  return object ? entryOf(object) : null;
}

/** Keeps track [id]'s entry as given (a new one, or in place of the one there) */
export function putEntry(r2, { id, state, at, tries = 0, error, lines }) {
  const customMetadata = { state, at, tries: String(tries) };
  if (error) customMetadata.error = error;
  if (lines != null) customMetadata.lines = String(lines);
  return r2.put(keyOf(id), '', { customMetadata });
}

/** Takes track [id] off the queue (nothing happens when it is not there) */
export const dropEntry = (r2, id) => r2.delete(keyOf(id));
