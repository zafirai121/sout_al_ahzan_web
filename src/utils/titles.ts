// The technical numbering some titles carry ("1243. 1243. كلهم الراحو حسين",
// "784. ناديتك", "008 - نار الهجر", "03 - يا حسين"), left out where a title is
// shown. Its rules live in cloudflare/title-numbering.js, so the site's pages
// and what the server writes for search engines (cloudflare/titles.js) follow
// the same ones. Titles the rules don't settle are listed for a person to
// review (scripts/title-review.mjs).
import { withoutTechnicalNumbering as withoutNumbering } from '../../cloudflare/title-numbering.js';

/** The title without its technical numbering; the title as it was when only that would be left. */
export const withoutTechnicalNumbering = (title: string): string => withoutNumbering(title);

/** What a person reviewing the titles should look at (nothing is changed by it). */
export function titleNotes(title: string): string[] {
  const notes: string[] = [];
  if (withoutTechnicalNumbering(title) !== title.trim()) notes.push('ترقيم تقني');
  if (/[|｜]/.test(title)) notes.push('فاصل عمودي');
  if (/\.(mp3|m4a|aac|wav|ogg|opus|flac)$/i.test(title.trim())) notes.push('امتداد ملف');
  const words = title.trim().split(/\s+/);
  if (words.length >= 4 && words.length % 2 === 0 && words.slice(0, words.length / 2).join(' ') === words.slice(words.length / 2).join(' ')) notes.push('تكرار');
  return notes;
}

/** A reciter's name in Latin letters only (it may have an Arabic name to review). */
export const isLatinName = (name: string) => /^[A-Za-z][A-Za-z .'_-]*$/.test(name.trim());
