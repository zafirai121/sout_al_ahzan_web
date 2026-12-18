// Searching by a line of a poem: a track's words as Gemini hears them, for
// search only. They are never shown to anyone (Gemini makes up lines over
// chest-beating and Iraqi dialect: cloudflare/lyrics.js); a line someone
// types is looked for in them (cloudflare/search_text.js). Gemini is asked
// for each distinct verse once, the chorus and the lines sung again left
// out, with no harakat and no times: less made up, less to keep.
// Phase 1 tries it on a few tracks (functions/api/admin/transcribe-pilot.js).
// (tests: scripts/site/transcribe_pilot.test.mjs)
import { DEFAULT_THINKING, thinkingConfig } from './lyrics.js';
import { normalizeArabic, withoutMarks } from './search_text.js';

/** The models it is tried with: Flash-Lite (a larger free quota) and Flash (heard best when timing) */
export const SEARCH_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];

export const SEARCH_PROMPT = `You are listening to an Arabic Shia elegy (latmiya, qasida, nai or du'a) sung or recited by a reciter (radood), often in Iraqi dialect, often over chest-beating (latm) and a chorus.
Write down the words that are sung, for a search index: listeners will look for the track by typing a line they remember.

Rules:
- Each distinct verse or phrase once only. Never repeat the opening refrain (the mustahal / chorus) or any line that is sung again: write it the first time only.
- Write only what you clearly hear. Skip anything unclear or covered by chest-beating, music or the crowd. Never guess, complete or invent a line.
- Arabic letters only, as the words are pronounced (dialect as it is sung). No diacritics (no tashkeel, no harakat), no tatweel.
- No timestamps, no numbering, no speaker names, no titles, no notes or comments.
- One verse or half-verse per item, as it is sung.
- If nothing is sung or recited in Arabic, return an empty list.`;

// The answer's shape: Gemini must answer with exactly this
export const SEARCH_SCHEMA = {
  type: 'OBJECT',
  properties: {
    lines: { type: 'ARRAY', items: { type: 'STRING', description: 'One distinct verse or phrase, as heard, without diacritics' } },
  },
  required: ['lines'],
};

/** The request for one file already uploaded to Gemini */
export function transcribeRequest(model, fileUri, mimeType, thinkingLevel = DEFAULT_THINKING) {
  const generationConfig = {
    temperature: 0,
    maxOutputTokens: 16384,
    responseMimeType: 'application/json',
    responseSchema: SEARCH_SCHEMA,
  };
  const thinking = thinkingConfig(model, thinkingLevel);
  if (thinking) generationConfig.thinkingConfig = thinking;
  return {
    contents: [{ role: 'user', parts: [{ fileData: { mimeType, fileUri } }, { text: SEARCH_PROMPT }] }],
    generationConfig,
  };
}

const MAX_HEARD_LINES = 1500;
const MAX_HEARD_LENGTH = 300;

/**
 * The lines Gemini heard ({ lines: [...] }), as they are kept: harakat and
 * tatweel taken off (should any come), single spaces, a line with no letter
 * dropped, a very long one cut between words, and each line once (two that
 * read the same once normalized are one).
 */
export function heardLines(raw) {
  const list = Array.isArray(raw?.lines) ? raw.lines : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    let line = withoutMarks(item).replace(/\s+/g, ' ').trim();
    if (!/\p{L}/u.test(line)) continue;
    if (line.length > MAX_HEARD_LENGTH) {
      const cut = line.lastIndexOf(' ', MAX_HEARD_LENGTH);
      line = line.slice(0, cut > 0 ? cut : MAX_HEARD_LENGTH);
    }
    const key = normalizeArabic(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= MAX_HEARD_LINES) break;
  }
  return out;
}

/** The text kept to be searched (phase 2): the lines normalized, one per row */
export const searchText = (lines) => lines.map(normalizeArabic).filter(Boolean).join('\n');
