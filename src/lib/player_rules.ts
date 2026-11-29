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

/**
 * After a track that cannot be played (missing, or not audio), the
 * [failedInRow]-th in a row: whether to go on to the next one. Not past the
 * end of the queue, not round a repeated queue more than once, and never more
 * than MAX_SKIPS in a row (a connection that is down fails every track).
 */
export const skipAfterFailure = (failedInRow: number, length: number, at: number, repeat: boolean): boolean =>
  failedInRow < Math.min(MAX_SKIPS, length) && nextIndex(length, at, repeat) !== null;

/** What the system's "now playing" is told of the position; null while the length is unknown. */
export function positionState(duration: number, position: number, playbackRate: number): MediaPositionState | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  return {
    duration,
    position: Math.min(Math.max(0, Number.isFinite(position) ? position : 0), duration),
    playbackRate: playbackRate > 0 ? playbackRate : 1,
  };
}
