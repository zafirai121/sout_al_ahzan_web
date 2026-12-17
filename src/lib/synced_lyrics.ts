// What the lyrics view asks /api/lyrics (functions/api/lyrics.js): a track's
// written words, timed line by line with its audio; and which line is being
// sung at a moment of the track.
// (tests: scripts/site/synced_lyrics.test.mjs)

export type LyricLine = { time: number; text: string };

// text: the words written for the track ('' when nobody wrote any: then there
// is nothing to show, and nothing is asked)
export type LyricsState =
  | { status: 'done'; lines: LyricLine[] }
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

/** What there is for a track, as anyone may read it */
export async function readLyrics(trackId: string): Promise<LyricsState> {
  try {
    const res = await fetch(`/api/lyrics?id=${encodeURIComponent(trackId)}`, { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    const text = typeof body.text === 'string' ? body.text : '';
    if (res.status === 202) return { status: 'processing', text };
    if (!res.ok) return { status: 'blocked', reason: 'unavailable', text: '' };
    if (body.status === 'done') {
      const lines = asLines(body.lines);
      if (lines.length) return { status: 'done', lines };
    }
    return { status: body.status === 'failed' ? 'failed' : 'none', text };
  } catch {
    return { status: 'blocked', reason: 'busy', text: '' };
  }
}

/** Asks for a track's written words to be timed now; the answer comes when they are (a minute or so) */
export async function requestLyrics(trackId: string, accessToken: string, text = ''): Promise<LyricsState> {
  try {
    const res = await fetch('/api/lyrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ id: Number(trackId) }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 202) return { status: 'processing', text };
    // Nobody wrote its words (they may have been taken away meanwhile)
    if (res.status === 422 && body.error === 'no text') return { status: 'none', text: '' };
    if (res.ok && body.status === 'done') {
      const lines = asLines(body.lines);
      if (lines.length) return { status: 'done', lines };
    }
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
