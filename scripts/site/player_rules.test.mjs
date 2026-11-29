// The player's queue rules (src/lib/player_rules.ts), the tracks it passes
// over (src/lib/audio_recovery.ts cannotPlay), and the saved file's name and
// address (src/utils/download.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasNext, MAX_SKIPS, nextIndex, positionState, previousIndex, skipAfterFailure, stoppedAfterFailures } from '../../src/lib/player_rules.ts';
import { cannotPlay, shouldRetry } from '../../src/lib/audio_recovery.ts';
import { downloadName, downloadSaid, withCacheBuster } from '../../src/utils/download.ts';

test('nextGoesOnAndStopsAtTheEndUnlessRepeated', () => {
  assert.equal(nextIndex(3, 0, false), 1);
  assert.equal(nextIndex(3, 2, false), null);
  assert.equal(nextIndex(3, 2, true), 0);
  // Not in the queue (another list replaced it): its first track
  assert.equal(nextIndex(3, -1, false), 0);
  assert.equal(nextIndex(0, -1, true), null);
});

test('aQueueOfOneRepeatedPlaysThatTrackAgain', () => {
  // The player then starts it over itself: setting the same track changes nothing
  assert.equal(nextIndex(1, 0, true), 0);
  assert.equal(nextIndex(1, 0, false), null);
});

test('previousOnTheFirstTrackStartsItOver', () => {
  assert.equal(previousIndex(3, 0, false), 0);
  assert.equal(previousIndex(3, 0, true), 2);
  assert.equal(previousIndex(3, 2, false), 1);
  assert.equal(previousIndex(0, -1, false), null);
});

test('nextFromAHeadsetAtTheEndLeadsNowhere', () => {
  assert.equal(hasNext(3, 2, false), false);
  assert.equal(hasNext(3, 1, false), true);
  assert.equal(hasNext(3, 2, true), true);
  assert.equal(hasNext(1, 0, true), false);
  assert.equal(hasNext(3, -1, false), false);
});

test('aTrackThatCannotBePlayedIsPassedOverAFewTimesAtMost', () => {
  // Missing or not audio, never started: passed over. A network failure is asked for again instead
  assert.equal(cannotPlay(4, false), true);
  assert.equal(cannotPlay(3, false), true);
  assert.equal(cannotPlay(2, false), false);
  assert.equal(shouldRetry(2, false), true);
  assert.equal(cannotPlay(1, false), false);
  assert.equal(cannotPlay(4, true), false);
  assert.equal(cannotPlay(undefined, false), false);

  assert.equal(skipAfterFailure(1, 10, 3, false), true);
  assert.equal(skipAfterFailure(MAX_SKIPS, 10, 3, false), false);
  // The last track, or a queue of one: the player stops there
  assert.equal(skipAfterFailure(1, 10, 9, false), false);
  assert.equal(skipAfterFailure(1, 1, 0, true), false);
  // Round a repeated queue of two: once each, then it stops
  assert.equal(skipAfterFailure(1, 2, 1, true), true);
  assert.equal(skipAfterFailure(2, 2, 0, true), false);
});

test('afterPreviousATrackThatCannotBePlayedIsPassedOverBackwards', () => {
  // 2, 5 (missing), 8: "previous" from 8 reaches 5 (index 1); the step goes on back, to 2
  assert.equal(skipAfterFailure(1, 3, 1, false, 'previous'), true);
  assert.equal(previousIndex(3, 1, false), 0);
  // "next" keeps going on, as before
  assert.equal(skipAfterFailure(1, 3, 1, false, 'next'), true);
  assert.equal(skipAfterFailure(1, 3, 1, false), true);
  // The first track, not repeated: nothing before it, the player stops there (not onto itself)
  assert.equal(skipAfterFailure(1, 3, 0, false, 'previous'), false);
  // Repeated: on back round to the last, but not round more than once nor past MAX_SKIPS
  assert.equal(skipAfterFailure(1, 3, 0, true, 'previous'), true);
  assert.equal(skipAfterFailure(3, 3, 0, true, 'previous'), false);
  assert.equal(skipAfterFailure(MAX_SKIPS, 10, 5, false, 'previous'), false);
  // A queue of one: never onto itself
  assert.equal(skipAfterFailure(1, 1, 0, true, 'previous'), false);
  // All of a list missing: two passed over, the third stops it (3 in a row)
  assert.equal(skipAfterFailure(1, 5, 0, false), true);
  assert.equal(skipAfterFailure(2, 5, 1, false), true);
  assert.equal(skipAfterFailure(3, 5, 2, false), false);
});

test('aStopAfterSeveralTracksThatCannotBePlayedSaysHowMany', () => {
  assert.equal(stoppedAfterFailures(2), 'تعذّر تشغيل مقطعين متتاليين، فتوقّف المشغّل. جرّب مقطعاً آخر أو أعد المحاولة لاحقاً.');
  assert.equal(stoppedAfterFailures(3), 'تعذّر تشغيل 3 مقاطع متتالية، فتوقّف المشغّل. جرّب مقطعاً آخر أو أعد المحاولة لاحقاً.');
  assert.match(stoppedAfterFailures(11), /11 مقطعاً متتالياً/);
});

test('theSystemIsToldThePositionOnceTheLengthIsKnown', () => {
  assert.equal(positionState(NaN, 3, 1), null);
  assert.equal(positionState(Infinity, 3, 1), null);
  assert.equal(positionState(0, 0, 1), null);
  assert.deepEqual(positionState(200, 50, 1), { duration: 200, position: 50, playbackRate: 1 });
  assert.deepEqual(positionState(200, 250, 0), { duration: 200, position: 200, playbackRate: 1 });
  assert.deepEqual(positionState(200, -1, 1.5), { duration: 200, position: 0, playbackRate: 1.5 });
});

test('aDownloadKeepsTheFilesOwnExtension', () => {
  assert.equal(downloadName('يا حسين - باسم', 'https://soutalahzan.com/a/b.mp3'), 'يا حسين - باسم.mp3');
  assert.equal(downloadName('يا حسين', 'https://soutalahzan.com/user_uploads/u/audio_1_a.m4a'), 'يا حسين.m4a');
  assert.equal(downloadName('x', 'https://soutalahzan.com/a/b.FLAC?v=2'), 'x.flac');
  assert.equal(downloadName('x', 'https://soutalahzan.com/a/b'), 'x.mp3');
  assert.equal(downloadName('x', 'https://soutalahzan.com/a/b.exe'), 'x.mp3');
  assert.equal(downloadName('a/b: c?', 'https://soutalahzan.com/a.ogg'), 'a b c.ogg');
  assert.equal(downloadName('  ', 'not an address'), 'track.mp3');
  assert.equal(downloadName('x.mp3', 'https://soutalahzan.com/x.mp3'), 'x.mp3');
});

test('theCacheBusterJoinsTheAddressesOwnQuery', () => {
  assert.equal(withCacheBuster('https://soutalahzan.com/a.mp3', 5), 'https://soutalahzan.com/a.mp3?t=5');
  assert.equal(withCacheBuster('https://soutalahzan.com/a.mp3?v=2', 5), 'https://soutalahzan.com/a.mp3?v=2&t=5');
  assert.equal(withCacheBuster('https://soutalahzan.com/a.mp3#x', 5), 'https://soutalahzan.com/a.mp3?t=5');
  assert.notEqual(downloadSaid('ERROR'), downloadSaid('CORS_FALLBACK'));
});
