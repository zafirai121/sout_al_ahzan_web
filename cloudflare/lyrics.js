// Synced lyrics: a track's words as a person wrote them (its `lyrics`), each
// line with the second the reciter starts it. Gemini hears the track and is
// given the written lines by number; it answers with numbers and times only,
// never a word, so the words shown are always the ones written
// (functions/api/lyrics.js; scripts/batch_lyrics.py asks the same with the
// same words).
//
// Words written by Gemini from the audio alone were tried first and dropped:
// over chest-beating and Iraqi dialect it made up whole lines.
//
// Gemini is called over its REST API, not the @google/genai package: in a
// Worker that package reads the whole file into memory before uploading it,
// while here the file goes from the bucket to Google as a stream, so a long
// recording costs neither memory nor CPU time.
// (tests: scripts/site/synced_lyrics.test.mjs)
import { SUPABASE_URL } from './seo.js';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
// gemini-2.5-flash is no longer offered to new keys (Google, December 2026).
// Tried on the library's tracks: 3.5 Flash heard them best (about 45 s for 4
// minutes of audio); 3.5 Flash-Lite answers in 10 s with more mistakes
export const DEFAULT_MODEL = 'gemini-3.5-flash';
/**
 * How much 3.x models think first (GEMINI_THINKING: MINIMAL, LOW, MEDIUM,
 * HIGH). Unset: the model's own choice, which heard them best and no slower
 * than MINIMAL when tried
 */
export const DEFAULT_THINKING = '';

/** Longest track timed on request (scripts/batch_lyrics.py has its own) */
export const MAX_SECONDS = 30 * 60;
/** …when the admin asks (the studio, /studio): a long majlis too */
export const ADMIN_MAX_SECONDS = 60 * 60;
/** A track with no known duration: the largest file, about 30 minutes at 160 kbps (the admin's: about an hour) */
export const MAX_BYTES_UNKNOWN_DURATION = 40 * 1024 * 1024;
export const ADMIN_MAX_BYTES_UNKNOWN_DURATION = 80 * 1024 * 1024;
/** Tracks timed on request in 24 hours: by one account, and by everyone together */
export const PER_DAY = { account: 5, site: 100 };
/** A track left "processing" longer than this (its request died half way) may be taken again */
export const STALE_LOCK_MS = 15 * 60 * 1000;

const MAX_LINES = 1500;
/** Written lines given to Gemini at most (a poem has far fewer) */
const MAX_UNITS = 600;
/** A written line longer than this (a paragraph with no line breaks) is cut between words */
const MAX_UNIT_LENGTH = 300;
const CUT_LENGTH = 120;
const DAY = 24 * 60 * 60 * 1000;

// Where a written poem breaks into the lines sung one at a time: its own line
// breaks, and the marks put between the halves of a verse (asterisks, a tab,
// three spaces or more). scripts/batch_lyrics.py splits with the same pattern.
export const UNIT_BREAKS = String.raw`\r\n|\r|\n|\t| {3,}|\s*\*+\s*`;
const HAS_WORD = /[\p{L}\p{N}]/u;

/**
 * The lines of a written poem, as Gemini is given them and as they are shown:
 * each as written, its spaces made single; lines with no word dropped; a long
 * paragraph cut between words.
 */
export function lyricUnits(text) {
  if (typeof text !== 'string') return [];
  const units = [];
  for (const piece of text.split(new RegExp(UNIT_BREAKS))) {
    const unit = (piece ?? '').replace(/\s+/g, ' ').trim();
    if (!HAS_WORD.test(unit)) continue;
    if (unit.length <= MAX_UNIT_LENGTH) units.push(unit);
    else {
      let part = '';
      for (const word of unit.split(' ')) {
        if (part && part.length + 1 + word.length > CUT_LENGTH) {
          units.push(part);
          part = word;
        } else {
          part = part ? `${part} ${word}` : word;
        }
      }
      if (part) units.push(part);
    }
    if (units.length >= MAX_UNITS) return units.slice(0, MAX_UNITS);
  }
  return units;
}

/** A short mark of the written lines: a failure is kept for these words only */
export function textKey(units) {
  let h = 0x811c9dc5;
  for (const ch of units.join('\n')) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * What synced_lyrics holds for words ([units]) Gemini failed on: a list, as
 * the database takes nothing else there (audio_library_synced_lyrics_is_array,
 * supabase/migrations/add_synced_lyrics.sql). scripts/batch_lyrics.py writes the same.
 */
export const failureMark = (units) => [{ failed: textKey(units) }];

/** Whether [value] (synced_lyrics) says that these very words failed: a list, or the bare object written before */
export const failedOn = (value, units) => (Array.isArray(value) ? value[0] : value)?.failed === textKey(units);

/** Whether timed lines still show the words written now (each is one of its lines) */
export function linesMatch(lines, units) {
  const written = new Set(units);
  return Array.isArray(lines) && lines.length > 0 && lines.every((l) => written.has(l?.text));
}

// What Gemini is asked; the numbered lines follow it (scripts/batch_lyrics.py
// sends the very same text)
export const PROMPT = `You are timing the lyrics of an Arabic Shia elegy (latmiya, qasida or nai) sung or recited by a reciter (radood).
After these rules come the poem's lines exactly as a person wrote them, one per row, each after its number. Listen to the audio and say when the reciter starts singing each line.

Rules:
- Answer with line numbers and times only. Never write, correct or add words.
- Give a line each time it is sung: when a line or a chorus is sung again, give its number again at the time it is sung again.
- "time" is when the reciter starts that line, as MM:SS from the start of the audio (H:MM:SS after the first hour). Times only grow.
- Lines the reciter does not sing are left out. Music, chest-beating (latm), the crowd's chants and applause are not lines.
- If none of the lines is sung, return an empty array.

The lines:`;

/** The whole question for these written lines */
export const promptFor = (units) => `${PROMPT}\n${units.map((unit, i) => `${i + 1}. ${unit}`).join('\n')}`;

// The answer's shape: Gemini must answer with exactly this
export const RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      time: { type: 'STRING', description: 'When the reciter starts this line, MM:SS (H:MM:SS after an hour)' },
      line: { type: 'INTEGER', description: "The line's number in the list given" },
    },
    required: ['time', 'line'],
    propertyOrdering: ['time', 'line'],
  },
};

const THINKING_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);

/**
 * How much [model] thinks first, for its request's generationConfig; null:
 * as the model likes. 2.5 Flash thinks by default, and heard no better for
 * it; 3.x is given a level only when one is set (it refuses a budget)
 */
export function thinkingConfig(model, thinkingLevel = DEFAULT_THINKING) {
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-3/.test(model) && THINKING_LEVELS.has(thinkingLevel)) return { thinkingLevel };
  return null;
}

/** The request for one file already uploaded to Gemini, with the lines written for it */
export function generateRequest(model, fileUri, mimeType, units, thinkingLevel = DEFAULT_THINKING) {
  const generationConfig = {
    temperature: 0,
    maxOutputTokens: 32768,
    responseMimeType: 'application/json',
    responseSchema: RESPONSE_SCHEMA,
  };
  const thinking = thinkingConfig(model, thinkingLevel);
  if (thinking) generationConfig.thinkingConfig = thinking;
  return {
    contents: [{ role: 'user', parts: [{ fileData: { mimeType, fileUri } }, { text: promptFor(units) }] }],
    generationConfig,
  };
}

/** Seconds from "MM:SS", "M:SS.s", "H:MM:SS" or a number of seconds; null when it is none of them */
export function parseClock(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const [, h, mm, ss] = m;
  if (Number(ss) >= 60 || (h !== undefined && Number(mm) >= 60)) return null;
  return Number(h || 0) * 3600 + Number(mm) * 60 + Number(ss);
}

/** A track's duration column ("M:SS" or "H:MM:SS") in seconds; null when unknown */
export function durationSeconds(duration) {
  const seconds = parseClock(duration);
  return seconds && seconds > 0 ? seconds : null;
}

/**
 * Gemini's answer as lines to keep and show: each number given replaced by
 * the written line it names, with its time in seconds (to a tenth); entries
 * with no time, a number not in the list, or past the end of the track,
 * dropped; in the order they are sung.
 */
export function cleanLines(raw, units, duration = null) {
  if (!Array.isArray(raw) || !Array.isArray(units)) return [];
  const lines = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const time = parseClock(item.time);
    const n = typeof item.line === 'number' || typeof item.line === 'string' ? Number(item.line) : NaN;
    if (time === null || !Number.isInteger(n) || n < 1 || n > units.length) continue;
    if (duration && time > duration + 2) continue;
    const at = Math.round(time * 10) / 10;
    // The same line at the same moment said twice is one
    if (seen.has(`${at}:${n}`)) continue;
    seen.add(`${at}:${n}`);
    lines.push({ time: at, text: units[n - 1] });
  }
  // Stable: lines given the same second stay in the order they were sung
  lines.sort((a, b) => a.time - b.time);
  return lines.slice(0, MAX_LINES);
}

/**
 * Whether timed lines may be kept: at least one; each a line written
 * ([units]); each time a number of seconds, from 0 to the end of the track
 * (2 seconds over allowed, as cleanLines does); and the times never going back.
 */
export function timedLinesOk(lines, units, duration = null) {
  if (!Array.isArray(lines) || !lines.length || !linesMatch(lines, units)) return false;
  let last = 0;
  for (const { time } of lines) {
    if (typeof time !== 'number' || !Number.isFinite(time) || time < last) return false;
    if (duration && time > duration + 2) return false;
    last = time;
  }
  return true;
}

/** lyrics_sync_source of lines the admin timed by hand (supabase/migrations/add_manual_lyrics_sync.sql) */
export const MANUAL = 'manual';

/**
 * Lines the admin timed by hand in the studio (functions/api/lyrics-timing.js)
 * as they are kept: each { time, text }, its time to a tenth of a second.
 * null when there are none or too many, or any is not a written line
 * ([units]), has no time, or goes back in time or past the end of the track
 * (timedLinesOk).
 */
export function manualLines(raw, units, duration = null) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_LINES) return null;
  const lines = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || typeof item.text !== 'string') return null;
    if (typeof item.time !== 'number' || !Number.isFinite(item.time) || item.time < 0) return null;
    // Rounding keeps the order: times in order stay in order
    lines.push({ time: Math.round(item.time * 10) / 10, text: item.text });
  }
  return timedLinesOk(lines, units, duration) ? lines : null;
}

// Where a track's file is: in the bucket behind soutalahzan.com (read through
// the R2 binding), or in Supabase's public storage. Any other address is not
// fetched: the server never reads a link a user chose.
const R2_BASE = 'https://soutalahzan.com/';
const STORAGE_BASE = `${SUPABASE_URL}/storage/v1/object/public/`;

/** { kind: 'r2', key } or { kind: 'url', url } for a track's file_url; null for any other */
export function audioSource(fileUrl) {
  if (typeof fileUrl !== 'string' || fileUrl.length > 2000) return null;
  if (fileUrl.startsWith(R2_BASE)) {
    let key;
    try {
      key = decodeURIComponent(new URL(fileUrl).pathname.slice(1));
    } catch {
      return null;
    }
    return key && !key.split('/').includes('..') ? { kind: 'r2', key } : null;
  }
  if (fileUrl.startsWith(STORAGE_BASE)) return { kind: 'url', url: fileUrl };
  return null;
}

// The library's files are mp3, m4a and opus (the types @google/genai gives them)
const AUDIO_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/opus', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };

/** The file's type: as stored when it is an audio type, else from its extension */
export function audioMime(name, storedType) {
  const stored = (storedType || '').split(';')[0].trim().toLowerCase();
  if (/^audio\/[a-z0-9.+-]+$/.test(stored)) return stored;
  const ext = String(name).split(/[?#]/)[0].split('.').pop().toLowerCase();
  return AUDIO_TYPES[ext] || 'audio/mpeg';
}

/** Whether a track this long (seconds, or bytes when its duration is unknown) is too long to time on request; [admin]: asked by the admin */
export function tooLong(seconds, bytes, admin = false) {
  if (seconds) return seconds > (admin ? ADMIN_MAX_SECONDS : MAX_SECONDS);
  return bytes > (admin ? ADMIN_MAX_BYTES_UNKNOWN_DURATION : MAX_BYTES_UNKNOWN_DURATION);
}

// Each request on its way to Gemini leaves an empty key in the bucket, named
// by when it came: the requests of the last day are those listed after
// "a day ago" (the same way uploads are counted, cloudflare/upload-limits.js)
const accountPrefix = (uid) => `lyrics/requests/${uid}/`;
const SITE_PREFIX = 'lyrics/all/';

/** 'account' or 'site' when that many tracks were timed on request in the last 24 hours; else null */
export async function overLyricsLimit(r2, uid, now = Date.now()) {
  const full = async (prefix, most) => {
    const listed = await r2.list({ prefix, startAfter: `${prefix}${now - DAY}`, limit: most });
    return listed.objects.length >= most;
  };
  if (await full(accountPrefix(uid), PER_DAY.account)) return 'account';
  if (await full(SITE_PREFIX, PER_DAY.site)) return 'site';
  return null;
}

/** Counts one request (by [uid], for track [trackId]) */
export async function noteLyricsRequest(r2, uid, trackId, now = Date.now()) {
  await Promise.all([
    r2.put(`${accountPrefix(uid)}${now}_${trackId}`, ''),
    r2.put(`${SITE_PREFIX}${now}_${trackId}`, ''),
  ]);
}

/** A failure on the way. retry: worth asking again later (Gemini busy, out of quota, a dropped connection) */
export class LyricsError extends Error {
  constructor(message, { retry = false } = {}) {
    super(message);
    this.retry = retry;
  }
}

// Busy or out of quota (429) and Google's own failures (5xx) may pass. So may
// what is the site's fault and no track's: its key (401, 403), its credit
// (402), its model (404). Anything else won't: the track is marked failed.
// https://aistudio.google.com/docs/api-errors
const MAY_PASS = new Set([401, 402, 403, 404, 429]);
const failed = (res, step) => new LyricsError(`${step}: ${res.status}`, { retry: MAY_PASS.has(res.status) || res.status >= 500 });

const BUSY_PAUSES = [5000, 15000];

// Gemini's own reasons to stop or refuse; none of them changes on asking again
const REFUSED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE', 'OTHER', 'MAX_TOKENS', 'MALFORMED_FUNCTION_CALL']);

/**
 * Sends the audio to Gemini with the written lines ([units]) and returns its
 * answer as it gave it, numbers and times (cleanLines turns them into lines).
 * The audio is streamed (body, of [size] bytes) into a resumable upload; the
 * uploaded copy is deleted from Google's servers in every case once it has
 * been read.
 */
export async function alignLyrics({ model = DEFAULT_MODEL, thinkingLevel = DEFAULT_THINKING, units, ...rest }) {
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(model)) throw new LyricsError('bad model name', { retry: true });
  if (!Array.isArray(units) || !units.length) throw new LyricsError('no written lines');
  const { value } = await askAboutAudio({
    ...rest,
    model,
    request: (fileUri, fileType) => generateRequest(model, fileUri, fileType, units, thinkingLevel),
  });
  return value;
}

/**
 * One audio file put to Gemini: streamed (body, of [size] bytes) into a
 * resumable upload, asked with [request] (fileUri, mimeType) => the
 * generateContent body, and deleted from Google's servers in every case once
 * it has been read. Returns { value: the JSON it answered, usage: its
 * usageMetadata }. alignLyrics times written lines with it; the search's
 * transcripts (cloudflare/transcribe.js) are asked with it too.
 */
export async function askAboutAudio({ apiKey, model, request, body, size, mimeType, name, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(model)) throw new LyricsError('bad model name');
  const key = { 'x-goog-api-key': apiKey };
  const call = async (url, init) => {
    try {
      return await fetchImpl(url, init);
    } catch (err) {
      throw new LyricsError(`connection: ${err?.message || err}`, { retry: true });
    }
  };

  // 1. Where to send the bytes
  const start = await call(`${GEMINI_BASE}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      ...key,
      'content-type': 'application/json',
      'x-goog-upload-protocol': 'resumable',
      'x-goog-upload-command': 'start',
      'x-goog-upload-header-content-length': String(size),
      'x-goog-upload-header-content-type': mimeType,
    },
    body: JSON.stringify({ file: { display_name: name } }),
  });
  if (!start.ok) throw failed(start, 'upload start');
  const uploadUrl = start.headers.get('x-goog-upload-url');
  // The key goes only to Google
  if (!uploadUrl || !uploadUrl.startsWith(`${GEMINI_BASE}/`)) throw new LyricsError('no upload address', { retry: true });

  // 2. The bytes, in one go
  const sent = await call(uploadUrl, {
    method: 'POST',
    headers: { 'content-length': String(size), 'x-goog-upload-offset': '0', 'x-goog-upload-command': 'upload, finalize' },
    body,
  });
  if (!sent.ok) throw failed(sent, 'upload');
  let file = (await sent.json().catch(() => null))?.file;
  if (!file?.name || !file?.uri || !/^files\/[a-z0-9-]+$/i.test(file.name)) throw new LyricsError('upload gave no file', { retry: true });

  try {
    // 3. Ready to be read (audio usually is at once)
    for (let i = 0; file.state === 'PROCESSING' && i < 30; i++) {
      await wait(2000);
      const res = await call(`${GEMINI_BASE}/v1beta/${file.name}`, { headers: key });
      if (!res.ok) throw failed(res, 'file state');
      file = { ...file, ...(await res.json()) };
    }
    if (file.state === 'FAILED') throw new LyricsError('Gemini could not read the file');
    if (file.state === 'PROCESSING') throw new LyricsError('file still processing', { retry: true });

    // 4. The answer (the times, or the words heard). Gemini is often busy
    // for a moment (503, 429): the file is already there, so it is asked
    // twice more, after 5 and 15 seconds
    const ask = () => call(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { ...key, 'content-type': 'application/json' },
      body: JSON.stringify(request(file.uri, file.mimeType || mimeType)),
    });
    let res = await ask();
    for (const pause of BUSY_PAUSES) {
      if (res.status !== 503 && res.status !== 429) break;
      await wait(pause);
      res = await ask();
    }
    if (!res.ok) throw failed(res, 'generate');
    const answer = await res.json().catch(() => null);
    if (answer?.promptFeedback?.blockReason) throw new LyricsError(`refused: ${answer.promptFeedback.blockReason}`);
    const candidate = answer?.candidates?.[0];
    if (!candidate) throw new LyricsError('no answer', { retry: true });
    if (REFUSED.has(candidate.finishReason)) throw new LyricsError(`stopped: ${candidate.finishReason}`);
    const text = (candidate.content?.parts ?? []).map((p) => p.text ?? '').join('');
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new LyricsError('answer is not JSON');
    }
    return { value, usage: answer.usageMetadata ?? null };
  } finally {
    // Never left on Google's servers (they would go by themselves in 48 hours)
    await call(`${GEMINI_BASE}/v1beta/${file.name}`, { method: 'DELETE', headers: key }).catch(() => {});
  }
}
