// Phase 1 of searching by a line: how well the words Gemini heard
// (cloudflare/transcribe.js) find their track, measured on the tracks whose
// words a person wrote, and how much they would take to keep for the whole
// library. Worked out in the admin's browser (/admin/transcribe) from the
// answers kept there. Both sides are normalized (cloudflare/search_text.js)
// before they are compared.
// (tests: scripts/site/transcribe_pilot.test.mjs)
import { lyricUnits } from './lyrics.js';
import { FOUND_AT, lineScore, normalizeArabic, searchDoc, searchQuery, searchWords } from './search_text.js';
import { searchText } from './transcribe.js';

/** Words typed in a short search: a listener remembers a few words of a line */
export const SHORT_QUERY_WORDS = 4;

// A credit line ("كلمات: …", "أداء: …"): written above the poem, never sung
const CREDIT = /^[^:：]{0,25}[:：]/;

/** The lines of the words a person wrote that a listener might type: sung lines of two words or more */
export function writtenQueries(lyrics) {
  return lyricUnits(lyrics || '')
    .filter((line) => !CREDIT.test(line))
    .filter((line) => searchWords(line).length >= 2);
}

const share = (part, whole) => (whole ? part / whole : null);
const sum = (list, f) => list.reduce((n, x) => n + (f(x) || 0), 0);
const bytesOf = (text) => new TextEncoder().encode(text).length;

/**
 * The numbers for one model. [tracks]: [{ id, seconds, lyrics? }] (lyrics:
 * the words a person wrote); [heard]: { [id]: { lines, ms?, usage? } } its
 * answers; [other]: the other model's answers, to see how far they agree;
 * [library]: { tracks, minutes } the whole library.
 */
export function measureModel({ tracks, heard, other = {}, library }) {
  const done = tracks.filter((t) => Array.isArray(heard[t.id]?.lines));
  const docs = new Map(done.map((t) => [t.id, searchDoc(heard[t.id].lines)]));

  // 1. The written lines, typed whole and in part: is their own track found, and first?
  const written = done.filter((t) => writtenQueries(t.lyrics).length);
  const tally = () => ({ queries: 0, found: 0, first: 0, wrong: 0, wrongAny: 0 });
  const whole = tally();
  const short = tally();
  const look = (into, text, own) => {
    const query = searchQuery(text);
    const mine = lineScore(query, docs.get(own));
    let above = 0;
    let wrong = 0;
    for (const [id, doc] of docs) {
      if (id === own) continue;
      const score = lineScore(query, doc);
      if (score > mine) above++;
      if (score >= FOUND_AT) wrong++;
    }
    into.queries++;
    if (mine >= FOUND_AT) into.found++;
    if (mine >= FOUND_AT && above === 0) into.first++;
    into.wrong += wrong;
    if (wrong) into.wrongAny++;
  };
  for (const t of written) {
    for (const line of writtenQueries(t.lyrics)) {
      look(whole, line, t.id);
      const words = searchWords(line);
      if (words.length > SHORT_QUERY_WORDS) look(short, words.slice(0, SHORT_QUERY_WORDS).join(' '), t.id);
    }
  }
  const others = Math.max(docs.size - 1, 0);
  const rates = (x) => ({
    queries: x.queries,
    found: share(x.found, x.queries),
    first: share(x.first, x.queries),
    // Wrong tracks that matched a line, on average, and the share of the others that did
    wrongPerQuery: share(x.wrong, x.queries),
    wrongShare: others && x.queries ? x.wrong / (x.queries * others) : null,
    anyWrong: share(x.wrongAny, x.queries),
  });

  // 2. The lines Gemini heard on those tracks that are not in the written words (made up, or not written)
  let heardLinesCount = 0;
  let inPoem = 0;
  for (const t of written) {
    const poem = searchDoc(writtenQueries(t.lyrics));
    for (const line of heard[t.id].lines) {
      if (searchWords(line).length < 2) continue;
      heardLinesCount++;
      if (lineScore(searchQuery(line), poem) >= FOUND_AT) inPoem++;
    }
  }

  // 3. The other model's answers for the same tracks: the lines both heard
  let compared = 0;
  let agreed = 0;
  const both = done.filter((t) => Array.isArray(other[t.id]?.lines));
  for (const t of both) {
    const theirs = searchDoc(other[t.id].lines);
    for (const line of heard[t.id].lines) {
      if (searchWords(line).length < 2) continue;
      compared++;
      if (lineScore(searchQuery(line), theirs) >= FOUND_AT) agreed++;
    }
  }

  // 4. What keeping them takes: the normalized text, by minute of audio, for the whole library
  const timed = done.filter((t) => t.seconds > 0);
  const minutes = sum(timed, (t) => t.seconds) / 60;
  const textBytes = sum(timed, (t) => bytesOf(searchText(heard[t.id].lines)));
  const perMinute = minutes ? textBytes / minutes : null;
  const libraryText = perMinute != null && library?.minutes ? perMinute * library.minutes : null;

  const usage = done.map((t) => heard[t.id].usage).filter(Boolean);
  const timedUsage = timed.filter((t) => heard[t.id].usage);
  const promptTokens = sum(timedUsage, (t) => heard[t.id].usage.promptTokenCount);
  const timedMinutes = sum(timedUsage, (t) => t.seconds) / 60;

  return {
    tracks: done.length,
    writtenTracks: written.length,
    whole: rates(whole),
    short: rates(short),
    heard: { lines: heardLinesCount, inPoem: share(inPoem, heardLinesCount) },
    agree: { tracks: both.length, lines: compared, share: share(agreed, compared) },
    lines: { total: sum(done, (t) => heard[t.id].lines.length), perMinute: minutes ? sum(timed, (t) => heard[t.id].lines.length) / minutes : null },
    size: {
      minutes,
      textBytes,
      perMinute,
      libraryText,
      // pg_trgm's GIN index is about one to three times the text it indexes; measured for real in phase 2
      libraryIndex: libraryText != null ? [libraryText, libraryText * 3] : null,
      // A row's own cost (id, dates, header), whatever its text
      libraryRows: library?.tracks ? library.tracks * 64 : null,
    },
    tokens: {
      promptPerMinute: timedMinutes ? promptTokens / timedMinutes : null,
      outputPerTrack: usage.length ? sum(usage, (u) => (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) / usage.length : null,
    },
    secondsPerTrack: share(sum(done, (t) => heard[t.id].ms) / 1000, done.filter((t) => heard[t.id].ms).length),
  };
}

/** How one track's heard lines compare with its written words: the share of written lines found */
export function trackFound(track, lines) {
  const queries = writtenQueries(track.lyrics);
  if (!queries.length || !Array.isArray(lines)) return null;
  const doc = searchDoc(lines);
  return queries.filter((q) => lineScore(searchQuery(q), doc) >= FOUND_AT).length / queries.length;
}

export { FOUND_AT, normalizeArabic };
