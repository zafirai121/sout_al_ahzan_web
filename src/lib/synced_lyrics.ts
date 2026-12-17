// What the lyrics view asks /api/lyrics (functions/api/lyrics.js): a track's
// written words, timed line by line with its audio; and which line is being
// sung at a moment of the track. Words sent by a listener go to
// /api/lyrics-submit (kept for the admin's review; the admin's own are kept
// at once), and a search for them on the web is a link away.
// (tests: scripts/site/synced_lyrics.test.mjs)

export type LyricLine = { time: number; text: string };

/**
 * Where timed lines came from: the words a person wrote, timed by Gemini or by
 * the admin by hand in the studio (/studio); or (before that stopped) Gemini's hearing
 */
export type LyricsSource = 'aligned_from_text' | 'manual' | 'transcribed';

// text: the words written for the track ('' when nobody wrote any: then there
// is nothing to show, and nothing is asked)
export type LyricsState =
  /** kept: the admin's timing again failed, and the lines timed before stay */
  | { status: 'done'; lines: LyricLine[]; source?: LyricsSource | null; text?: string; kept?: boolean }
  | { status: 'processing'; text: string }
  | { status: 'none' | 'failed'; text: string }
  /** Can't be had now: not signed in, guest, today's limit, too long, busy, unavailable */
  | { status: 'blocked'; reason: BlockedReason; text: string };

export type BlockedReason = 'sign-in' | 'guest' | 'limit-account' | 'limit-site' | 'too-long' | 'busy' | 'unavailable';

/** Lines light up this much before their time: the eye reads a little ahead of the voice */
const LEAD = 0.15;

/**
 * The index of the line being sung at [time] seconds: the last that has
 * started (of several at the same second, the last of them); -1 before the
 * first.
 */
export function activeLine(lines: LyricLine[], time: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time + LEAD) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

const asLines = (value: unknown): LyricLine[] =>
  Array.isArray(value)
    ? value.filter((l): l is LyricLine => typeof l?.time === 'number' && typeof l?.text === 'string')
    : [];

const asSource = (value: unknown): LyricsSource | null =>
  value === 'aligned_from_text' || value === 'manual' || value === 'transcribed' ? value : null;

/** A done answer as the view keeps it; null when it has no line */
function doneOf(body: { lines?: unknown; source?: unknown; text?: unknown }, kept = false): LyricsState | null {
  const lines = asLines(body.lines);
  if (!lines.length) return null;
  const done: LyricsState = { status: 'done', lines, source: asSource(body.source), text: typeof body.text === 'string' ? body.text : '' };
  return kept ? { ...done, kept } : done;
}

/** What there is for a track, as anyone may read it */
export async function readLyrics(trackId: string): Promise<LyricsState> {
  try {
    const res = await fetch(`/api/lyrics?id=${encodeURIComponent(trackId)}`, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    const text = typeof body.text === 'string' ? body.text : '';
    if (res.status === 202) return { status: 'processing', text };
    if (!res.ok) return { status: 'blocked', reason: 'unavailable', text: '' };
    const done = body.status === 'done' ? doneOf(body) : null;
    if (done) return done;
    return { status: body.status === 'failed' ? 'failed' : 'none', text };
  } catch {
    return { status: 'blocked', reason: 'busy', text: '' };
  }
}

/**
 * Asks for a track's written words to be timed now; the answer comes when
 * they are (a minute or so). [force]: timed again even when they were (the
 * admin only: the server refuses anyone else).
 */
export async function requestLyrics(trackId: string, accessToken: string, text = '', force = false): Promise<LyricsState> {
  try {
    const res = await fetch('/api/lyrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(force ? { id: Number(trackId), forceResync: true } : { id: Number(trackId) }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 202) return { status: 'processing', text };
    // Nobody wrote its words (they may have been taken away meanwhile)
    if (res.status === 422 && body.error === 'no text') return { status: 'none', text: '' };
    // Timed again and failed, or busy: what was timed before stays
    const done = body.status === 'done' ? doneOf(body, Boolean(body.error)) : null;
    if (done) return done;
    if (res.ok) return { status: body.status === 'failed' ? 'failed' : 'none', text: typeof body.text === 'string' ? body.text : text };
    const reason: BlockedReason =
      res.status === 401 ? 'sign-in'
        : res.status === 403 ? 'guest'
          : res.status === 413 ? 'too-long'
            : res.status === 429 ? (body.limit === 'site' ? 'limit-site' : 'limit-account')
              : res.status === 503 ? 'busy'
                : 'unavailable';
    return { status: 'blocked', reason, text };
  } catch {
    // The connection dropped: it may still be timed; the view asks again
    return { status: 'processing', text };
  }
}

/** What the listener is told when the lines can't be had now */
export const BLOCKED_SAID: Record<BlockedReason, string> = {
  'sign-in': 'لم تُزامَن هذه الكلمات مع الصوت بعد. سجّل الدخول لمزامنتها، وتُحفظ لكل المستمعين.',
  guest: 'لم تُزامَن هذه الكلمات مع الصوت بعد. أنشئ حساباً لمزامنتها، وتُحفظ لكل المستمعين.',
  'limit-account': 'زامنت كلمات ٥ مقاطع اليوم، وهو الحد اليومي. جرّب غداً.',
  'limit-site': 'بلغ الموقع حد مزامنة الكلمات لهذا اليوم. جرّب غداً.',
  'too-long': 'هذا المقطع أطول من ٣٠ دقيقة، وتُزامَن كلمات المقاطع الطويلة لاحقاً.',
  busy: 'خدمة المزامنة مشغولة الآن. حاول بعد قليل.',
  unavailable: 'الكلمات المتزامنة غير متاحة حالياً.',
};

/** What the lyrics view says of where its lines came from */
export const SOURCE_SAID: Record<LyricsSource, string> = {
  aligned_from_text: 'مزامنة من نص القصيدة',
  manual: 'مزامنة يدوية',
  transcribed: 'كُتبت آلياً وقد يقع فيها خطأ',
};

/** A Google search for a track's words: «كلمات <the track> <the reciter>» */
export function lyricsSearchUrl(title: string, reciter: string): string {
  const query = ['كلمات', title, reciter].map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

export type SubmitResult =
  | { ok: true; status: 'applied' | 'pending' }
  | { ok: false; error: SubmitError };
export type SubmitError = 'sign-in' | 'guest' | 'short' | 'long' | 'source' | 'limit' | 'not-found' | 'unavailable';

/** Sends a track's words: kept at once for the admin, for review for anyone else */
export async function submitLyrics(trackId: string, accessToken: string, lyricsText: string, sourceUrl = ''): Promise<SubmitResult> {
  try {
    const res = await fetch('/api/lyrics-submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ trackId: Number(trackId), lyricsText, sourceUrl: sourceUrl.trim() || null }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && (body.status === 'applied' || body.status === 'pending')) return { ok: true, status: body.status };
    const error: SubmitError =
      res.status === 401 ? 'sign-in'
        : res.status === 403 ? 'guest'
          : res.status === 404 ? 'not-found'
            : res.status === 429 ? 'limit'
              : body.error === 'text too short' ? 'short'
                : body.error === 'text too long' ? 'long'
                  : body.error === 'bad source url' ? 'source'
                    : 'unavailable';
    return { ok: false, error };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** What the listener is told when their words could not be sent */
export const SUBMIT_SAID: Record<SubmitError, string> = {
  'sign-in': 'سجّل الدخول لإرسال الكلمات.',
  guest: 'أنشئ حساباً لإرسال الكلمات.',
  short: 'النص قصير جداً. اكتب كلمات القصيدة كاملة.',
  long: 'النص أطول من المسموح (٢٠٬٠٠٠ حرف).',
  source: 'رابط المصدر غير صالح. يجب أن يبدأ بـ https:// أو http://',
  limit: 'أرسلت ١٠ مرات اليوم، وهو الحد اليومي. جرّب غداً.',
  'not-found': 'لم نجد هذا المقطع.',
  unavailable: 'تعذّر الإرسال الآن. حاول بعد قليل.',
};
