// People type the same Arabic word many ways (احمد / أحمد, فاطمه / فاطمة,
// علي / على, كربلاء / كربلا, باسم الكربلايي / باسم الكربلائي, ما سامحكم / ما سامحکم,
// يا حسين / ياحسين, العبّاس / العباس). Turn each search word into a forgiving
// case-insensitive regex for PostgREST's `imatch` operator (~*) so spaces,
// hamzas, harakat (tashkeel/shadda/tatweel) and Persian keyboard variants
// never hide a matching poem or reciter.

// Arabic diacritics (tashkeel/harakat), superscript alef, tatweel, standalone hamza,
// and invisible directional/joiner marks
const STRIP_MARKS = /[\u064B-\u065F\u0670\u0640\u0621\u200B-\u200F\uFEFF]/g;
// Same marks allowed optionally between characters in PostgreSQL POSIX regex (~*)
const OPT_MARKS = '[\u064B-\u065F\u0670\u0640\u0621\u200C-\u200F]*';
const OPT_MARKS_OR_SPACE = '[\u064B-\u065F\u0670\u0640\u0621\u200C-\u200F ]*';

const VARIANTS: Record<string, string> = {
  'ا': '[اأإآٱ]', 'أ': '[اأإآٱ]', 'إ': '[اأإآٱ]', 'آ': '[اأإآٱ]', 'ٱ': '[اأإآٱ]',
  'ه': '[هةہۀ]', 'ة': '[هةہۀ]', 'ہ': '[هةہۀ]', 'ۀ': '[هةہۀ]',
  'ي': '[يىئی]', 'ى': '[يىئی]', 'ئ': '[يىئی]', 'ی': '[يىئی]',
  'و': '[وؤ]', 'ؤ': '[وؤ]',
  'ك': '[كک]', 'ک': '[كک]',
};

// Common Arabic compound prefixes where users often omit or add a space
// (e.g. ياحسين ↔ يا حسين, عبدالله ↔ عبد الله, ابوالفضل ↔ ابو الفضل, ماسامحك ↔ ما سامحك)
const COMPOUND_PREFIXES = ['عبد', 'ابو', 'ابي', 'يا', 'ام', 'ال', 'ما', 'لا', 'في', 'من', 'بن', 'ذي', 'ذو'];

const REGEX_META = /[\\^$.*+?()[\]{}|]/g;
// Separators/punctuation that should act like spaces rather than breaking queries
const SEPARATORS = /["\\,|_\-()[\]{}«»؟?!.,،؛:]+/g;

const foldChar = (ch: string): string => {
  if (ch === 'أ' || ch === 'إ' || ch === 'آ' || ch === 'ٱ') return 'ا';
  if (ch === 'ة' || ch === 'ہ' || ch === 'ۀ') return 'ه';
  if (ch === 'ى' || ch === 'ئ' || ch === 'ی') return 'ي';
  if (ch === 'ؤ') return 'و';
  if (ch === 'ک') return 'ك';
  return ch;
};

/** Normalize user input: trim, strip invisible marks, turn punctuation into spaces, collapse whitespace. */
export const cleanSearchQuery = (query: string): string =>
  query
    .replace(/[\u200B-\u200F\uFEFF]/g, '')
    .replace(SEPARATORS, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Normalize Arabic text for fast client-side filtering (Library Sidebar, Folder Picker, Categories). */
export const normalizeArabic = (value: string): string =>
  [...value.toLowerCase().replace(STRIP_MARKS, '')]
    .map(foldChar)
    .join('')
    .replace(SEPARATORS, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Client-side Arabic matcher: matches even if the user adds/removes spaces,
 * hamzas, harakat, tatweel, or uses Persian ك/ي variants.
 */
export function matchesArabic(haystack: string, query: string): boolean {
  const q = normalizeArabic(query);
  if (!q) return true;
  const target = normalizeArabic(haystack);
  if (!target) return false;
  const words = q.split(' ').filter(Boolean);
  if (words.every(w => target.includes(w))) return true;
  const compactQ = q.replace(/\s+/g, '');
  if (compactQ.length >= 2 && target.replace(/\s+/g, '').includes(compactQ)) return true;
  return false;
}

const escapeAtom = (ch: string) => VARIANTS[ch] ?? ch.replace(REGEX_META, '\\$&');

const toPattern = (word: string): string => {
  const chars = [...word.replace(STRIP_MARKS, '')];
  if (chars.length === 0) return '';
  const folded = chars.map(foldChar).join('');
  // If the word starts with a common compound Arabic prefix (e.g. ياحسين, عبدالله),
  // allow an optional space right after the prefix so it also matches "يا حسين" / "عبد الله".
  const splitAfter = COMPOUND_PREFIXES.find(p => folded.length >= p.length + 2 && folded.startsWith(p))?.length ?? -1;

  let out = '';
  for (let i = 0; i < chars.length; i++) {
    out += escapeAtom(chars[i]);
    if (i < chars.length - 1) {
      out += i === splitAfter - 1 ? OPT_MARKS_OR_SPACE : OPT_MARKS;
    }
  }
  return out;
};

/** Per-word regex patterns for PostgREST `imatch`, tolerant of hamzas, harakat and compound spaces. */
export const searchPatterns = (query: string): string[] =>
  cleanSearchQuery(query)
    .split(/\s+/)
    .map(toPattern)
    .filter(Boolean);

/**
 * Space-agnostic fallback pattern (e.g. "غصنالهيل" ↔ "غصن الهيل" or "اب خرابه" ↔ "ابخرابه"):
 * used automatically when the primary word-split query yields no results.
 */
export const spacelessPattern = (query: string): string | null => {
  const compact = cleanSearchQuery(query).replace(/\s+/g, '').replace(STRIP_MARKS, '');
  const chars = [...compact];
  if (chars.length < 2 || chars.length > 28) return null;
  return chars.map(escapeAtom).join(OPT_MARKS_OR_SPACE);
};

// One `.or()` term: the word appears in the title or in the reciter's name
export const titleOrReciter = (pattern: string): string =>
  `title.imatch."${pattern}",reciter_name.imatch."${pattern}"`;
