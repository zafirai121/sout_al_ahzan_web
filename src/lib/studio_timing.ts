// The studio's timing by hand (/studio): the admin listens to a track, sped up
// if they like, and taps «التالي» as each written line starts (or taps the
// line itself: a chorus sung again, a line skipped). Each tap is a stamp: a
// line of the words (by its place among them) and the second it started.
// What is kept is the stamps in the order sung, as the lines the lyrics view
// shows ({ time, text }: functions/api/lyrics-timing.js checks them again).
//
// The words are split into lines exactly as the server splits them
// (cloudflare/lyrics.js, cloudflare/lyrics_submit.js), so every line kept is
// one of the lines of the words kept.
// (tests: scripts/site/lyrics_studio.test.mjs)
import { durationSeconds, lyricUnits, parseClock } from '../../cloudflare/lyrics.js';
import { cleanLyricsText, textProblem } from '../../cloudflare/lyrics_submit.js';
import type { LyricLine } from './synced_lyrics';

/** A line of the words (its place among them) and the second it starts */
export type Stamp = { line: number; time: number };

/** The speeds offered; 1.5 at first: Arabic sung fast is still followed at it */
export const SPEEDS = [1, 1.25, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];
export const FIRST_SPEED: Speed = 1.5;

/**
 * How long a finger takes to tap once a line is heard (seconds of real
 * time): at 2× the track has gone on twice as far meanwhile, so a tap is
 * taken back this long times the speed.
 */
export const REACTION = 0.2;
/** One press of − or + in the review */
export const NUDGE = 0.2;
/** «تراجع» plays again from this long before the stamp it takes back */
export const UNDO_BACK = 3;
/** A second tap on the same line this soon after the first is the same tap */
const SAME_TAP = 1;

const tenth = (t: number) => Math.round(t * 10) / 10;

/** The words as they will be kept, and their lines as the server splits them */
export function studioWords(raw: string): { text: string; units: string[]; problem: string | null } {
  const text = cleanLyricsText(raw);
  return { text, units: lyricUnits(text), problem: textProblem(text) };
}

/** The second a tap at [now] (the track's time when tapped), at [speed], says the line started */
export function tapTime(now: number, speed: number): number {
  return Math.max(0, tenth(now - REACTION * speed));
}

/** How many stamps start at or before [t] (stamps are in time order) */
function upTo(stamps: Stamp[], t: number): number {
  let k = 0;
  while (k < stamps.length && stamps[k].time <= t) k++;
  return k;
}

/** The line «التالي» stamps at [t]: the one after the last stamped before then; -1 past the last line */
export function nextLine(stamps: Stamp[], t: number, count: number): number {
  const k = upTo(stamps, t);
  const line = k ? stamps[k - 1].line + 1 : 0;
  return line < count ? line : -1;
}

/**
 * The stamps with [line] stamped at [t]: put where it falls in time. When the
 * stamp after that is the same line, it is that line timed again (the admin
 * went back a little and tapped it anew); a second tap on a line just stamped
 * is the same tap.
 */
export function stamp(stamps: Stamp[], line: number, t: number): Stamp[] {
  const k = upTo(stamps, t);
  const before = stamps[k - 1];
  if (before && before.line === line && t - before.time < SAME_TAP) return stamps;
  const out = stamps.slice();
  if (out[k] && out[k].line === line) out[k] = { line, time: t };
  else out.splice(k, 0, { line, time: t });
  return out;
}

/** Stamp [i] moved by [delta] seconds, kept between the stamps on either side */
export function nudge(stamps: Stamp[], i: number, delta: number): Stamp[] {
  if (!stamps[i]) return stamps;
  const low = i > 0 ? stamps[i - 1].time : 0;
  const high = i < stamps.length - 1 ? stamps[i + 1].time : Infinity;
  const out = stamps.slice();
  out[i] = { ...out[i], time: Math.min(high, Math.max(low, tenth(out[i].time + delta))) };
  return out;
}

/** The stamps without stamp [i] */
export const without = (stamps: Stamp[], i: number): Stamp[] => stamps.filter((_, j) => j !== i);

/** The stamps as the lines kept and shown: { time, text }, in the order sung */
export function linesOf(stamps: Stamp[], units: string[]): LyricLine[] {
  return stamps.filter((s) => s.line >= 0 && s.line < units.length).map((s) => ({ time: s.time, text: units[s.line] }));
}

/** Lines kept before, as stamps on these words (each at the first line with its words); others dropped */
export function stampsOf(lines: unknown, units: string[]): Stamp[] {
  if (!Array.isArray(lines)) return [];
  const at = new Map<string, number>();
  units.forEach((unit, i) => {
    if (!at.has(unit)) at.set(unit, i);
  });
  const stamps: Stamp[] = [];
  for (const l of lines) {
    const line = typeof l?.text === 'string' ? at.get(l.text) : undefined;
    if (line === undefined || typeof l.time !== 'number' || !Number.isFinite(l.time) || l.time < 0) continue;
    stamps.push({ line, time: tenth(l.time) });
  }
  return stamps.sort((a, b) => a.time - b.time);
}

/**
 * Where each line of the words [before] is in the words [after] (-1: gone).
 * The lines left as they were keep their stamps wherever they moved (the
 * longest run of lines the two have in common, in order); between two such,
 * lines changed in place (as many before as after: a word corrected) keep
 * theirs too; lines added, removed or split lose theirs.
 */
export function lineMap(before: string[], after: string[]): number[] {
  const n = before.length;
  const m = after.length;
  const map: number[] = new Array(n).fill(-1);
  // Most changes are in one place: what is the same at both ends is matched as is
  let head = 0;
  while (head < n && head < m && before[head] === after[head]) {
    map[head] = head;
    head++;
  }
  let tail = 0;
  while (tail < n - head && tail < m - head && before[n - 1 - tail] === after[m - 1 - tail]) {
    map[n - 1 - tail] = m - 1 - tail;
    tail++;
  }
  // The rest: the longest run in common (lengths from the end)
  const b = before.slice(head, n - tail);
  const a = after.slice(head, m - tail);
  const w = a.length + 1;
  const run = new Uint16Array((b.length + 1) * w);
  for (let i = b.length - 1; i >= 0; i--) {
    for (let j = a.length - 1; j >= 0; j--) {
      run[i * w + j] = b[i] === a[j] ? run[(i + 1) * w + j + 1] + 1 : Math.max(run[(i + 1) * w + j], run[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  let gapB = 0;
  let gapA = 0;
  // Lines between two kept ones, as many on each side: changed in place
  const inPlace = (endB: number, endA: number) => {
    if (endB - gapB === endA - gapA) for (let k = 0; k < endB - gapB; k++) map[head + gapB + k] = head + gapA + k;
  };
  while (i < b.length && j < a.length) {
    if (b[i] === a[j]) {
      inPlace(i, j);
      map[head + i] = head + j;
      i++;
      j++;
      gapB = i;
      gapA = j;
    } else if (run[(i + 1) * w + j] >= run[i * w + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  inPlace(b.length, a.length);
  return map;
}

/** The stamps once the words are changed (lineMap); those of lines gone are dropped and counted */
export function carryStamps(stamps: Stamp[], before: string[], after: string[]): { stamps: Stamp[]; dropped: number } {
  const map = lineMap(before, after);
  const kept = stamps.filter((s) => map[s.line] >= 0).map((s) => ({ line: map[s.line], time: s.time }));
  return { stamps: kept, dropped: stamps.length - kept.length };
}

/** The lines never stamped (their places) */
export function untimed(stamps: Stamp[], count: number): number[] {
  const timed = new Set(stamps.map((s) => s.line));
  return Array.from({ length: count }, (_, i) => i).filter((i) => !timed.has(i));
}

/** Where the track plays again from once the change made at [time] is taken back («تراجع») */
export const undoTarget = (time: number): number => Math.max(0, time - UNDO_BACK);

/** A time as the studio shows it: m:ss, or m:ss.t with [tenths] */
export function clock(seconds: number, tenths = false): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const whole = tenths ? Math.floor(safe * 10) / 10 : Math.floor(safe);
  const m = Math.floor(whole / 60);
  const s = whole - m * 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${m}:${ss}`;
}

/** [n] lines as Arabic counts them: «سطر واحد», «سطران», «٥ أسطر», «١٢ سطراً», «١٠٠ سطر» ([format]: its digits) */
export function lineCount(n: number, format: (n: number) => string = String): string {
  if (n === 1) return 'سطر واحد';
  if (n === 2) return 'سطران';
  const tail = n % 100;
  if (tail >= 3 && tail <= 10) return `${format(n)} أسطر`;
  if (tail >= 11) return `${format(n)} سطراً`;
  return `${format(n)} سطر`;
}

// ─── Words that come with their times ───────────────────────────────────────

/** A track's duration ("M:SS" or "H:MM:SS") in seconds; null when unknown */
export const trackSeconds = (duration: string | null | undefined): number | null => durationSeconds(duration ?? null);

// Marks a phone or another app may leave unseen in copied text (the direction
// of the writing, joiners): they would keep a time from being read
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
// A time at the start of a line: [01:05], [1:05.5], (01:05), 01:05 - …, ١:٠٥
const TIMED_LINE = /^\s*[[(]?\s*((?:\d{1,2}:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)\s*[\])]?\s*[-–—:|]?\s*(.*)$/;
// What is said about the singing, not sung: (إعادة), (×2 — حتى ~06:15), (مقدمة صوتية)
const NOTES = /\([^)]*\)|\[[^\]]*\]|（[^）]*）/g;
const TIMES = /[×x]\s*\d+\s*$/i;
const HAS_LETTER = /\p{L}/u;

export type TimedText = {
  /** The words, each line sung once, in the order first sung */
  text: string;
  /** Every line as sung (a chorus as often as it comes), in time order */
  stamps: Stamp[];
  /** Lines with a time and words found */
  lines: number;
  /** Lines with a time after the end of the track, left out */
  beyond: number;
};

/**
 * Words written with the time each line is sung, as Gemini's app or a
 * lyrics site gives them ("[01:05] ما أسامح والعذر ما ينقبل"): the words
 * and their stamps, so the track need not be heard from the start. What is
 * in brackets is left out (a line sung again marked (إعادة), (×2), the music
 * between), and a line with no words; a line sung again is the same line
 * stamped again. [end]: the track's length, when known: a time after it is
 * left out. null when fewer than two lines have a time: words with no times.
 */
export function timedText(raw: string, end: number | null = null): TimedText | null {
  const found: { time: number; text: string }[] = [];
  for (const row of raw.replace(UNSEEN, '').split(/\r\n|\r|\n/)) {
    // Arabic digits read as such (one for one: the words keep their own)
    const m = TIMED_LINE.exec(row.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
    if (!m) continue;
    const time = parseClock(m[1].replace(',', '.'));
    const words = row.slice(row.length - m[2].length)
      .replace(NOTES, ' ').replace(TIMES, ' ').replace(/[*\t]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—:|]+|[\s\-–—|]+$/g, '').trim();
    if (time === null || !HAS_LETTER.test(words)) continue;
    found.push({ time: tenth(time), text: words });
  }
  if (found.length < 2) return null;

  // Each line once, as the server splits the words (a long one may be cut: its first part takes the time)
  const units: string[] = [];
  const first = new Map<string, number>();
  for (const { text } of found) {
    if (first.has(text)) continue;
    const parts = lyricUnits(text) as string[];
    if (!parts.length) continue;
    first.set(text, units.length);
    units.push(...parts);
  }
  const kept = found.filter((f) => first.has(f.text) && (end === null || f.time <= end));
  const stamps = kept.map((f) => ({ line: first.get(f.text)!, time: f.time })).sort((a, b) => a.time - b.time);
  return { text: units.join('\n'), stamps, lines: found.length, beyond: found.length - kept.length };
}
