// The technical numbering some titles carry from the files or lists they came
// from ("1243. 1243. كلهم الراحو حسين", "784. ناديتك", "008 - نار الهجر",
// "03 - يا حسين"), left out where a title is shown: on the site's pages
// (src/utils/titles.ts) and in what the server writes for search engines
// (cloudflare/titles.js shownTitle). The title the library keeps is not
// changed (editing shows it as it is); only these few verified shapes go, and
// the title stays whole when nothing but them would be left. A number that is
// part of the name ("313 يا مهدي", "313 - يا مهدي") stays. The phone and web
// app follow the same rules (src/uploads.js there). Titles the rules don't
// settle are listed for a person to review (scripts/title-review.mjs).

// The same index twice: "1243. 1243. "
const REPEATED_INDEX = /^\s*([0-9٠-٩]{1,5})\s*[.\-–—_)]\s*\1\s*[.\-–—_)]\s*/;
// A track's number from a list or an album: "03 - ", "7. ", "Track 12 - "
const TRACK_NUMBER = /^\s*(track\s*)?[0-9٠-٩]{1,2}\s*[-._)]+\s*/i;
// A longer index with a full stop after it: "784. "
const DOTTED_INDEX = /^\s*[0-9٠-٩]{3,5}\.\s+/;
// A zero-padded index: "008 - "
const PADDED_INDEX = /^\s*[0٠][0-9٠-٩]{2,4}\s*[-–—_.)]\s*/;

const HAS_WORDS = /\p{L}.*\p{L}/u;

/** The title without its technical numbering; the title as it was when only that would be left. */
export function withoutTechnicalNumbering(title) {
  let t = String(title ?? '').replace(REPEATED_INDEX, '');
  t = t.replace(TRACK_NUMBER, '').replace(DOTTED_INDEX, '').replace(PADDED_INDEX, '').trim();
  return HAS_WORDS.test(t) ? t : String(title ?? '').trim();
}
