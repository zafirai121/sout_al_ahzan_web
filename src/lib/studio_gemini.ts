// The studio's «وقّت بـ Gemini» (src/app/studio/page.tsx), the way the
// site's lyrics view times words (src/lib/synced_lyrics.ts): the words, when
// changed, are kept as the track's own first (the admin's are kept at once,
// /api/lyrics-submit), then Gemini times them again (/api/lyrics with
// forceResync, the admin only). Gemini's lines are kept as soon as they come,
// and the studio puts them up for review; what is changed there is saved as
// timed by hand (/api/lyrics-timing).
// The calls come in as [calls], so this is tested without a network.
// (tests: scripts/site/lyrics_studio.test.mjs)
import type { LyricLine, LyricsState, SubmitResult } from './synced_lyrics';

export type GeminiError = 'busy' | 'failed' | 'kept' | 'too-long' | 'session' | 'words' | 'slow' | 'unavailable';
export type GeminiResult = { ok: true; lines: LyricLine[] } | { ok: false; error: GeminiError };

/** The site's lyrics calls (synced_lyrics.ts), and a clock to wait on */
export type GeminiCalls = {
  submit: (trackId: string, token: string, text: string) => Promise<SubmitResult>;
  request: (trackId: string, token: string, text: string, force: boolean) => Promise<LyricsState>;
  read: (trackId: string) => Promise<LyricsState>;
  wait: (ms: number) => Promise<void>;
};

/** While Gemini works on it, the track is asked about this often, for so long at most (an hour's track takes longer) */
export const POLL_MS = 5000;
export const POLL_FOR_MS = 10 * 60 * 1000;

/**
 * Gemini's timing of [text] for track [id]; [newText]: the words are not the
 * track's own yet, so they are kept first (and what was timed from the old
 * words goes with them, as when the site's form saves them).
 */
export async function timeWithGemini(calls: GeminiCalls, token: string, id: number, text: string, newText: boolean): Promise<GeminiResult> {
  const trackId = String(id);
  if (newText) {
    const sent = await calls.submit(trackId, token, text);
    if (!sent.ok) return { ok: false, error: sent.error === 'sign-in' || sent.error === 'guest' ? 'session' : 'words' };
    // Kept at once only for the admin; anyone else's would wait for review
    if (sent.status !== 'applied') return { ok: false, error: 'session' };
  }
  let state = await calls.request(trackId, token, text, true);
  // Being timed (or the connection dropped while it was): asked again until it is
  for (let waited = 0; state.status === 'processing' && waited < POLL_FOR_MS; waited += POLL_MS) {
    await calls.wait(POLL_MS);
    state = await calls.read(trackId);
  }
  return outcome(state);
}

function outcome(state: LyricsState): GeminiResult {
  switch (state.status) {
    case 'done':
      // Gemini failed this time, and the lines timed before stayed
      if (state.kept || state.source !== 'aligned_from_text') return { ok: false, error: 'kept' };
      return { ok: true, lines: state.lines };
    case 'processing':
      return { ok: false, error: 'slow' };
    case 'failed':
      return { ok: false, error: 'failed' };
    case 'none':
      // No words kept for the track, or given back to be tried again later
      return { ok: false, error: state.text ? 'busy' : 'words' };
    case 'blocked':
      return {
        ok: false,
        error: state.reason === 'sign-in' || state.reason === 'guest' ? 'session'
          : state.reason === 'too-long' ? 'too-long'
            : state.reason === 'busy' ? 'busy'
              : 'unavailable',
      };
  }
}

/** What the admin is told when Gemini's timing could not be had */
export const GEMINI_SAID: Record<GeminiError, string> = {
  busy: 'Gemini مشغول الآن. حاول بعد دقيقة.',
  failed: 'لم يستطع Gemini توقيت هذه الكلمات على صوت المقطع. تأكد أنها كلمات هذا المقطع نفسه، أو وقّتها يدوياً.',
  kept: 'لم ينجح Gemini هذه المرة، وبقي التوقيت السابق كما هو. حاول بعد قليل أو وقّتها يدوياً.',
  'too-long': 'هذا المقطع أطول من ساعة، ولا يوقّته Gemini. وقّته يدوياً.',
  session: 'انتهت جلسة الدخول. سجّل الدخول من جديد ثم حاول.',
  words: 'تعذّر حفظ الكلمات قبل إرسالها إلى Gemini. تحقق من الاتصال وحاول مجدداً.',
  slow: 'ما زال Gemini يعمل على هذا المقطع. افتحه بعد بضع دقائق لترى النتيجة.',
  unavailable: 'خدمة Gemini غير متاحة الآن. حاول لاحقاً.',
};
