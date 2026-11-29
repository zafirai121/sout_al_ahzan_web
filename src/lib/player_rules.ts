// Where "next" and "previous" go in the player's queue, when a track that
// cannot be played is passed over, and what the system's "now playing" is
// told (context/PlayerContext.tsx, components/PlayerBar.tsx).
// (tests: scripts/site/player_rules.test.mjs)

/**
 * The track after [at] in a queue of [length] (at: -1 when the one playing is
 * not in it): its index, or null at the end when the queue is not repeated.
 * A queue of one, repeated, gives that same track again.
 */
export function nextIndex(length: number, at: number, repeat: boolean): number | null {
  if (length <= 0) return null;
  const next = at + 1;
  if (next < length) return next;
  return repeat ? 0 : null;
}

/** The track before [at]: the last one from the first when repeated, else the first again (it starts over). */
export function previousIndex(length: number, at: number, repeat: boolean): number | null {
  if (length <= 0) return null;
  if (at > 0) return at - 1;
  return repeat ? length - 1 : 0;
}

/** Whether "next" (the button, a headset's or the lock screen's) leads to another track. */
export const hasNext = (length: number, at: number, repeat: boolean): boolean =>
  repeat ? length > 1 : at >= 0 && at < length - 1;

/** Tracks in a row that could not be played, after which the player stops instead of going on. */
export const MAX_SKIPS = 3;

/** The way the player last went in its queue ("next" also when a track or a list is chosen, or one ends). */
export type Step = 'next' | 'previous';

/**
 * After a track that cannot be played (missing, or not audio), the
 * [failedInRow]-th in a row: whether to go on past it, the same way the
 * player was going ([step]: back to an earlier track after "previous", so it
 * never bounces forward onto the one it came from). Not past either end of
 * the queue, not round a repeated queue more than once, and never more than
 * MAX_SKIPS in a row (a connection that is down fails every track).
 */
export function skipAfterFailure(failedInRow: number, length: number, at: number, repeat: boolean, step: Step = 'next'): boolean {
  if (failedInRow >= Math.min(MAX_SKIPS, length)) return false;
  if (step === 'next') return nextIndex(length, at, repeat) !== null;
  // "Previous" from the first track (not repeated) is that same track: nothing before it
  const before = previousIndex(length, at, repeat);
  return before !== null && before !== at;
}

/** How the player says it stopped after [failedInRow] tracks in a row could not be played (2 or more). */
export const stoppedAfterFailures = (failedInRow: number): string =>
  `تعذّر تشغيل ${failedInRow === 2 ? 'مقطعين متتاليين' : failedInRow <= 10 ? `${failedInRow} مقاطع متتالية` : `${failedInRow} مقطعاً متتالياً`}، فتوقّف المشغّل. جرّب مقطعاً آخر أو أعد المحاولة لاحقاً.`;

/** What the system's "now playing" is told of the position; null while the length is unknown. */
export function positionState(duration: number, position: number, playbackRate: number): MediaPositionState | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  return {
    duration,
    position: Math.min(Math.max(0, Number.isFinite(position) ? position : 0), duration),
    playbackRate: playbackRate > 0 ? playbackRate : 1,
  };
}
