// Synced lyrics: the reciter's words, line by line, each with the second it
// starts at, written by Gemini from the track's audio (functions/api/lyrics.js;
// scripts/batch_lyrics.py asks the same with the same words).
//
// Gemini is called over its REST API, not the @google/genai package: in a
// Worker that package reads the whole file into memory before uploading it,
// while here the file goes from the bucket to Google as a stream, so a long
// recording costs neither memory nor CPU time.
// (tests: scripts/site/synced_lyrics.test.mjs)
import { SUPABASE_URL } from './seo.js';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
// gemini-2.5-flash is no longer offered to new keys (Google, December 2026).
// Tried on the library's tracks: 3.5 Flash writes the words best (about 45 s
// for 4 minutes of audio); 3.5 Flash-Lite answers in 10 s with more mistakes
export const DEFAULT_MODEL = 'gemini-3.5-flash';
/**
 * How much 3.x models think first (GEMINI_THINKING: MINIMAL, LOW, MEDIUM,
 * HIGH). Unset: the model's own choice, which wrote the words best and no
 * slower than MINIMAL when tried
 */
export const DEFAULT_THINKING = '';

/** Longest track written on request (scripts/batch_lyrics.py has its own) */
export const MAX_SECONDS = 30 * 60;
/** A track with no known duration: the largest file, about 30 minutes at 160 kbps */
export const MAX_BYTES_UNKNOWN_DURATION = 40 * 1024 * 1024;
/** Tracks written on request in 24 hours: by one account, and by everyone together */
export const PER_DAY = { account: 5, site: 100 };
/** A track left "processing" longer than this (its request died half way) may be taken again */
export const STALE_LOCK_MS = 15 * 60 * 1000;

const MAX_LINES = 1500;
const MAX_LINE_LENGTH = 300;
const DAY = 24 * 60 * 60 * 1000;

// What Gemini is asked (scripts/batch_lyrics.py sends the very same text)
export const PROMPT = `You are transcribing an Arabic Shia elegy (latmiya, qasida or nai) sung or recited by a reciter (radood).
Write down only the words the reciter sings or recites, line by line, with the moment each line starts.

Rules:
- Only the reciter's voice. Skip music-only intros and endings, the sound of chest-beating (latm), the crowd's responses and chants, applause, silence, and anything said that is not part of the poem.
- One entry per verse or half-verse, as it is sung. When a line or a chorus is sung again, write it again at the time it is sung again.
- "time" is when the reciter starts that line, as MM:SS from the start of the audio (H:MM:SS after the first hour). Times only grow.
- "text" in Arabic script, exactly as pronounced: Iraqi dialect in its usual Iraqi spelling when it is sung in dialect, correct Modern Standard Arabic spelling when it is sung in fusha. No diacritics unless a word would be misread without them. No translation, no transliteration, no notes.
- When a word is unclear, write your best guess; never invent lines that are not sung.
- If there are no sung or recited words at all, return an empty array.`;

// The answer's shape: Gemini must answer with exactly this
export const RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      time: { type: 'STRING', description: 'When the reciter starts this line, MM:SS (H:MM:SS after an hour)' },
      text: { type: 'STRING', description: 'The line in Arabic script, as sung' },
    },
    required: ['time', 'text'],
    propertyOrdering: ['time', 'text'],
  },
};

const THINKING_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);

/** The request for one file already uploaded to Gemini */
export function generateRequest(model, fileUri, mimeType, thinkingLevel = DEFAULT_THINKING) {
  const generationConfig = {
    temperature: 0.2,
    maxOutputTokens: 32768,
    responseMimeType: 'application/json',
    responseSchema: RESPONSE_SCHEMA,
  };
  // 2.5 Flash thinks by default, and wrote no better for it; 3.x is given a
  // level only when one is set (it refuses a budget)
  if (/^gemini-2\.5-flash/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  else if (/^gemini-3/.test(model) && THINKING_LEVELS.has(thinkingLevel)) generationConfig.thinkingConfig = { thinkingLevel };
  return {
    contents: [{ role: 'user', parts: [{ fileData: { mimeType, fileUri } }, { text: PROMPT }] }],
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
 * Gemini's answer made safe to keep and show: each line with its time in
 * seconds (to a tenth), its text trimmed to one line; lines with no time or no
 * words, or past the end of the track, dropped; in the order they are sung.
 */
export function cleanLines(raw, duration = null) {
  if (!Array.isArray(raw)) return [];
  const lines = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const time = parseClock(item.time);
    const text = typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_LENGTH) : '';
    if (time === null || !text) continue;
    if (duration && time > duration + 2) continue;
    lines.push({ time: Math.round(time * 10) / 10, text });
  }
  // Stable: lines given the same second stay in the order they were sung
  lines.sort((a, b) => a.time - b.time);
  return lines.slice(0, MAX_LINES);
}

/** The lines as plain text, for the track's own `lyrics` when it has none */
export const linesToText = (lines) => lines.map((l) => l.text).join('\n');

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

/** Whether a track this long (seconds, or bytes when its duration is unknown) is written on request */
export function tooLong(seconds, bytes) {
  if (seconds) return seconds > MAX_SECONDS;
  return bytes > MAX_BYTES_UNKNOWN_DURATION;
}

// Each request on its way to Gemini leaves an empty key in the bucket, named
// by when it came: the requests of the last day are those listed after
// "a day ago" (the same way uploads are counted, cloudflare/upload-limits.js)
const accountPrefix = (uid) => `lyrics/requests/${uid}/`;
const SITE_PREFIX = 'lyrics/all/';

/** 'account' or 'site' when that many tracks were written on request in the last 24 hours; else null */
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

// Busy or out of quota (429) and Google's own failures (5xx) may pass; anything else won't
const failed = (res, step) => new LyricsError(`${step}: ${res.status}`, { retry: res.status === 429 || res.status >= 500 });

const BUSY_PAUSES = [5000, 15000];

// Gemini's own reasons to stop or refuse; none of them changes on asking again
const REFUSED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE', 'OTHER', 'MAX_TOKENS', 'MALFORMED_FUNCTION_CALL']);

/**
 * Sends the audio to Gemini and returns its lines as it gave them (cleanLines
 * makes them safe). The audio is streamed (body, of [size] bytes) into a
 * resumable upload; the uploaded copy is deleted from Google's servers in
 * every case once it has been read.
 */
export async function transcribe({ apiKey, model = DEFAULT_MODEL, thinkingLevel = DEFAULT_THINKING, body, size, mimeType, name, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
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

    // 4. The words. Gemini is often busy for a moment (503, 429): the file is
    // already there, so it is asked twice more, after 5 and 15 seconds
    const ask = () => call(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { ...key, 'content-type': 'application/json' },
      body: JSON.stringify(generateRequest(model, file.uri, file.mimeType || mimeType, thinkingLevel)),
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
    try {
      return JSON.parse(text);
    } catch {
      throw new LyricsError('answer is not JSON');
    }
  } finally {
    // Never left on Google's servers (they would go by themselves in 48 hours)
    await call(`${GEMINI_BASE}/v1beta/${file.name}`, { method: 'DELETE', headers: key }).catch(() => {});
  }
}
