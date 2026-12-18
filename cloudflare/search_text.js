// Searching by a line of a poem: the words as search compares them, and how
// close a line someone typed comes to a track's words (written by a person,
// or heard by Gemini for search only: cloudflare/transcribe.js). The measure
// is pg_trgm's, as Postgres would search them: the share of the line's
// trigrams found within a few neighbouring words of the track's.
// (tests: scripts/site/search_text.test.mjs)

// Harakat, shadda, sukun, the small high letters and Quranic marks, and the tatweel
const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

// The ways one letter is written, as one: the hamzas on alif, ta marbuta and
// alif maqsura as most people type them, and the Persian letters Iraqi words
// are written with (چ گ ڤ پ) and their look-alikes from Persian keyboards
const SAME = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ٲ': 'ا', 'ٳ': 'ا',
  'ة': 'ه', 'ۀ': 'ه', 'ھ': 'ه', 'ہ': 'ه',
  'ى': 'ي', 'ی': 'ي', 'ې': 'ي', 'ئ': 'ي',
  'ؤ': 'و',
  'چ': 'ج', 'ڇ': 'ج',
  'گ': 'ك', 'ک': 'ك', 'ڪ': 'ك',
  'ڤ': 'ف', 'ڥ': 'ف',
  'پ': 'ب',
  'ء': '',
};
const SAME_RE = new RegExp(`[${Object.keys(SAME).join('')}]`, 'g');
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

/** [text] without harakat, Quranic marks or tatweel; its letters as written */
export const withoutMarks = (text) => String(text ?? '').normalize('NFC').replace(MARKS, '');

/**
 * [text] as search compares it: one form for each letter (أ إ آ → ا, ة → ه,
 * ى → ي, چ → ج, گ → ك …), no harakat or tatweel, digits as 0-9, Latin in
 * lower case, anything not a letter or a digit a space, single spaces.
 */
export function normalizeArabic(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(MARKS, '')
    .replace(SAME_RE, (c) => SAME[c])
    .replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - (d >= '۰' ? 0x6f0 : 0x660)))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The words of [text], normalized */
export const searchWords = (text) => {
  const said = normalizeArabic(text);
  return said ? said.split(' ') : [];
};

/** A word's trigrams as pg_trgm takes them: two spaces before it, one after */
export function wordTrigrams(word) {
  const padded = `  ${word} `;
  const out = [];
  for (let i = 0; i + 3 <= padded.length; i++) out.push(padded.slice(i, i + 3));
  return out;
}

/** The trigrams of all [words], each once */
export function trigramSet(words) {
  const set = new Set();
  for (const w of words) for (const t of wordTrigrams(w)) set.add(t);
  return set;
}

/**
 * A track's words made ready to be searched many times: for each trigram,
 * the positions (in words) where it appears, in order.
 */
export function searchDoc(text) {
  const words = Array.isArray(text) ? text.flatMap(searchWords) : searchWords(text);
  const at = new Map();
  words.forEach((w, i) => {
    for (const t of new Set(wordTrigrams(w))) {
      const list = at.get(t);
      if (list) list.push(i);
      else at.set(t, [i]);
    }
  });
  return { words: words.length, at };
}

/** A line looked for (normalized as it was typed) */
export function searchQuery(text) {
  const words = searchWords(text);
  return { words, trigrams: [...trigramSet(words)] };
}

/**
 * How close [query] (searchQuery) comes to [doc] (searchDoc), 0 to 1: the
 * largest share of the line's trigrams found within any run of as many
 * words as it has, and one more (a word heard as two, or left out).
 */
export function lineScore(query, doc) {
  if (!query.trigrams.length || !doc.words) return 0;
  const span = Math.min(query.words.length + 1, doc.words);
  // hits[s]: how many of the line's trigrams are in the run of words from s
  const hits = new Int16Array(doc.words);
  for (const t of query.trigrams) {
    const list = doc.at.get(t);
    if (!list) continue;
    let covered = -1;
    for (const p of list) {
      const from = Math.max(p - span + 1, covered + 1, 0);
      for (let s = from; s <= p; s++) hits[s]++;
      covered = p;
    }
  }
  let best = 0;
  for (let s = 0; s < hits.length; s++) if (hits[s] > best) best = hits[s];
  return best / query.trigrams.length;
}

/** pg_trgm's own threshold for a word match (word_similarity_threshold) */
export const FOUND_AT = 0.6;
