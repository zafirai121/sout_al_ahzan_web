// Lyrics sent in by listeners: what is kept of the text and the link given
// (functions/api/lyrics-submit.js, functions/api/lyrics-review.js), and where
// a track's words are reset so they are timed again from the new text.
// (tests: scripts/site/synced_lyrics.test.mjs)

/** The text's bounds once cleaned (supabase/migrations/add_pending_lyrics_and_sync_mode.sql checks the same) */
export const MIN_TEXT = 10;
export const MAX_TEXT = 20000;
/** Sendings an account (not the admin) may make in 24 hours (the table's own rule says the same) */
export const SUBMITS_PER_DAY = 10;

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
// Control characters but the line break and the tab (which marks the halves of a verse)
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * The words as plain text: HTML taken away (its line breaks kept as such),
 * control characters dropped, each line's ends trimmed, spaces made single
 * but for three or more (between the halves of a verse: cloudflare/lyrics.js
 * splits there), and no more than one empty line in a row.
 */
export function cleanLyricsText(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (_, name) => ENTITIES[name.toLowerCase()])
    // Entities first, so an escaped tag is taken away too
    .replace(/<\s*br\s*\/?\s*>|<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<\/?[a-z!][^>]*>/gi, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(CONTROL, '');
  text = text
    .split('\n')
    .map((line) => line.trim().replace(/ {3,}/g, '   ').replace(/(?<! ) {2}(?! )/g, ' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

/** Why a cleaned text can't be kept, or null when it can */
export function textProblem(text) {
  if (text.length < MIN_TEXT || !/[\p{L}]/u.test(text)) return 'text too short';
  if (text.length > MAX_TEXT) return 'text too long';
  return null;
}

/**
 * The link to where the words were found: null when none was given; the
 * address as given when it is an http(s) one; undefined when it is anything
 * else (javascript:, data:, a file, spaces), which is refused.
 */
export function cleanSourceUrl(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 1000 || /\s/.test(value) || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A track's new words and what was timed from the old ones put away: its
 * lines are timed again from these on the next request (functions/api/lyrics.js)
 */
export const newWords = (text) => ({
  lyrics: text,
  synced_lyrics: null,
  lyrics_status: 'none',
  lyrics_updated_at: null,
  lyrics_sync_source: null,
});
