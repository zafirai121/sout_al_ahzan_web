"use client";

import React, { createContext, useContext, useState, ReactNode, useEffect, useRef, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';
import { cannotPlay, MAX_ATTEMPTS, retryDelay, shouldRetry, STALL_MS } from '@/lib/audio_recovery';
import { nextIndex, previousIndex, skipAfterFailure, type Step } from '@/lib/player_rules';

// Same counter the Flutter app bumps (Supabase RPC increment_listens)
const recordListen = (trackId: string) => {
  const rowId = Number(trackId);
  if (!Number.isInteger(rowId)) return;
  supabase.rpc('increment_listens', { row_id: rowId }).then(({ error }) => {
    if (error) console.warn('increment_listens failed:', error.message);
  });
};

export interface Track {
  id: string;
  title: string;
  artist: string;
  imageUrl?: string;
  audioUrl: string;
  reciterId?: string;
}

// The database gives ids as numbers, the pages as text: one form, so the same
// track is never two (twice in the recent list, or "not playing" while it plays)
const asTrack = (t: Track): Track => ({ ...t, id: String(t.id) });

/** A track that could not be played (missing, or not audio): passed over (the way the player was going), or the player stopped at it. */
export interface PlayFailure {
  title: string;
  /** Passed over to the next or the previous track; null: the player stopped at it */
  skipped: Step | null;
  /** How many in a row could not be played, this one included */
  inRow: number;
}

// An autoplay refusal (no tap behind it): the controls go back to "play"
const refusedToPlay = (e: unknown) => (e as { name?: string } | null)?.name === 'NotAllowedError';

// The tracks heard lately, kept in this browser (localStorage): read as it
// keeps them, the same list while it hasn't changed, and drawn again when it
// does (here, or in another tab of the site)
const RECENT_KEY = 'sout_recent_tracks';
const noRecent = (): Track[] => NO_RECENT;
const NO_RECENT: Track[] = [];
let recent: { raw: string | null; tracks: Track[] } | null = null;
let recentHereOnly = false; // the browser keeps nothing (a private window): this visit's list
const recentListeners = new Set<() => void>();
const subscribeRecent = (changed: () => void) => {
  recentListeners.add(changed);
  const fromAnotherTab = (e: StorageEvent) => { if (e.key === RECENT_KEY) changed(); };
  window.addEventListener('storage', fromAnotherTab);
  return () => {
    recentListeners.delete(changed);
    window.removeEventListener('storage', fromAnotherTab);
  };
};
const inBrowser = () => true;
const notInBrowser = () => false;
function readRecent(): Track[] {
  if (recentHereOnly && recent) return recent.tracks;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(RECENT_KEY);
  } catch {
    // nothing kept
  }
  if (recent && recent.raw === raw) return recent.tracks;
  // Older visits kept some ids as numbers, and some tracks without their
  // sound (they can't be played again): one of each, the ones that play
  let tracks = NO_RECENT;
  try {
    if (raw) {
      const seen = new Set<string>();
      tracks = (JSON.parse(raw) as Track[]).map(asTrack).filter(t => {
        if (!t.audioUrl || seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      });
    }
  } catch {
    tracks = NO_RECENT;
  }
  recent = { raw, tracks };
  return tracks;
}
/** The recent list from now on ([tracks]; null forgets it) */
function writeRecent(tracks: Track[] | null) {
  const raw = tracks && tracks.length ? JSON.stringify(tracks) : null;
  try {
    if (raw) localStorage.setItem(RECENT_KEY, raw);
    else localStorage.removeItem(RECENT_KEY);
    recentHereOnly = false;
  } catch {
    recentHereOnly = true;
  }
  recent = { raw, tracks: tracks ?? NO_RECENT };
  recentListeners.forEach(changed => changed());
}

interface PlayerContextType {
  currentTrack: Track | null;
  isPlaying: boolean;
  queue: Track[];
  recentTracks: Track[];
  /** The recent tracks have been read from the browser (there may be none) */
  recentLoaded: boolean;
  /** Forgets what the listener heard (this browser's history) */
  clearRecent: () => void;
  activeQueue: Track[];
  isShuffle: boolean;
  isRepeat: boolean;
  duration: number;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  volume: number;
  isMuted: boolean;
  playTrack: (track: Track) => void;
  playQueue: (tracks: Track[], startIndex?: number) => void;
  addToQueue: (track: Track) => void;
  playNext: () => void;
  playPrevious: () => void;
  togglePlayPause: () => void;
  setPlaying: (playing: boolean) => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  seekTo: (time: number) => void;
  setVolume: (vol: number) => void;
  setIsMuted: (muted: boolean) => void;
  contextView: 'now-playing' | 'queue' | null;
  toggleNowPlaying: () => void;
  toggleQueue: () => void;
  /** The synced lyrics shown over the page (SyncedLyrics), for whatever plays */
  lyricsOpen: boolean;
  toggleLyrics: () => void;
  /** The last track that could not be played, for a few seconds after */
  failure: PlayFailure | null;
}

const PlayerContext = createContext<PlayerContextType | undefined>(undefined);

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isRepeat, setIsRepeat] = useState(false);
  const [shuffledQueue, setShuffledQueue] = useState<Track[]>([]);
  const [contextView, setContextView] = useState<'now-playing' | 'queue' | null>('now-playing');
  const [lyricsOpen, setLyricsOpen] = useState(false);

  // Audio state — lives in context so it survives navigation
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  // A track that could not be played: said for a few seconds; and how many in a row
  const [failure, setFailure] = useState<PlayFailure | null>(null);
  const failureTimer = useRef(0);
  const failedInRow = useRef(0);
  // The queue as last drawn, for what the element's events decide (next, or stop)
  const queueInfo = useRef({ length: 0, at: -1, repeat: false });

  // The recent tracks, as this browser keeps them (none on the page built
  // ahead, and while it hydrates; then this browser's, at once)
  const recentTracks = useSyncExternalStore(subscribeRecent, readRecent, noRecent);
  const recentLoaded = useSyncExternalStore(subscribeRecent, inBrowser, notInBrowser);

  const addToRecent = (track: Track) => {
    const filtered = readRecent().filter(t => String(t.id) !== track.id);
    writeRecent([track, ...filtered].slice(0, 30)); // Keep last 30
  };

  const clearRecent = () => writeRecent(null);

  // Store the latest playNext function
  const playNextRef = useRef<(() => void) | null>(null);
  // The way the player last went in the queue, and the step past a track that
  // cannot be played (that same way: after "previous", back to an earlier one)
  const stepRef = useRef<Step>('next');
  const skipRef = useRef<((step: Step) => void) | null>(null);

  // A listen is counted once per track, the first time its audio actually
  // starts playing (pause/resume of the same track doesn't count again)
  const currentTrackRef = useRef<Track | null>(null);
  const countedTrackIdRef = useRef<string | null>(null);
  useEffect(() => {
    currentTrackRef.current = currentTrack;
    countedTrackIdRef.current = null;
  }, [currentTrack]);

  // A track whose connection dropped before its end (lib/audio_recovery.ts): where
  // it was, whether it must be asked for again, and the tries so far. Asking again
  // is the same track, so its listen is not counted twice (countedTrackIdRef)
  const isPlayingRef = useRef(false);
  const recovery = useRef({
    position: 0, // seconds reached (kept while the element is reloaded)
    resumeAt: null as number | null, // where to go back to once the file is read again
    started: false, // it played at all (a file that never could is not asked for again)
    broken: false, // stopped by the connection: play and seek read the file again
    attempts: 0,
    retryTimer: 0,
    stallTimer: 0,
    reload: null as (() => void) | null,
  });
  const clearRecoveryTimers = () => {
    const r = recovery.current;
    window.clearTimeout(r.retryTimer);
    window.clearTimeout(r.stallTimer);
    r.retryTimer = 0;
    r.stallTimer = 0;
  };

  // Create the audio element once and keep it for the app lifetime
  useEffect(() => {
    const audio = new Audio();
    audio.volume = 1;
    audioRef.current = audio;
    const r = recovery.current;

    // The same file asked for again (a new connection), from where it was
    const reload = () => {
      const track = currentTrackRef.current;
      if (!track) return;
      clearRecoveryTimers();
      r.broken = false;
      r.resumeAt = r.position;
      audio.src = track.audioUrl;
      audio.load();
      if (isPlayingRef.current) audio.play().catch(() => {});
    };
    r.reload = reload;

    // Stopped by the connection: tried again after a growing wait while they
    // still want it playing; paused, it is read again when they press play
    const recover = () => {
      clearRecoveryTimers();
      r.broken = true;
      if (!isPlayingRef.current) return;
      if (r.attempts >= MAX_ATTEMPTS) {
        setIsPlaying(false); // the play button again, to try once more
        return;
      }
      r.retryTimer = window.setTimeout(() => {
        r.retryTimer = 0;
        // Offline: tried as soon as the connection is back (below)
        if (navigator.onLine !== false) reload();
      }, retryDelay(r.attempts++));
    };

    audio.addEventListener('ended', () => {
      // Auto play next
      if (playNextRef.current) playNextRef.current();
    });

    // Paused or played by something other than the site's own controls (a
    // call, headphones taken out, another app's sound, the system resuming):
    // the controls, and the system's "now playing", follow what the element
    // does. The site's own pause sets isPlaying first; a track being read
    // (readyState 0), an ended one and a dropped connection are left to their own handling
    audio.addEventListener('pause', () => {
      if (!isPlayingRef.current || audio.ended || audio.readyState === 0 || r.broken || audio.error) return;
      setIsPlaying(false);
    });
    audio.addEventListener('play', () => {
      if (!isPlayingRef.current && currentTrackRef.current) setIsPlaying(true);
    });

    audio.addEventListener('playing', () => {
      // Playing again: the connection is fine
      r.started = true;
      r.broken = false;
      r.attempts = 0;
      failedInRow.current = 0;
      clearRecoveryTimers();
      const track = currentTrackRef.current;
      if (!track || countedTrackIdRef.current === track.id) return;
      countedTrackIdRef.current = track.id;
      recordListen(track.id);
    });

    audio.addEventListener('loadedmetadata', () => {
      setDuration(audio.duration || 0);
      // Read again after a dropped connection: back to where it was
      if (r.resumeAt != null) {
        const at = r.resumeAt;
        r.resumeAt = null;
        if (at > 0 && !(audio.duration && at >= audio.duration)) audio.currentTime = at;
      }
    });

    audio.addEventListener('durationchange', () => {
      setDuration(audio.duration || 0);
    });

    // Where it is (not while it is being read again, when the element says 0)
    const keepPosition = () => {
      if (r.resumeAt == null && !audio.seeking && audio.readyState > 0) r.position = audio.currentTime;
    };
    audio.addEventListener('timeupdate', keepPosition);
    audio.addEventListener('seeked', keepPosition);
    // Moved elsewhere in it (from any control): that is where it is, even while
    // the data for it is still on its way (or never comes)
    audio.addEventListener('seeking', () => {
      if (r.resumeAt == null) r.position = audio.currentTime;
    });

    // The connection failed (Chrome says so once its own tries are over)
    audio.addEventListener('error', () => {
      const track = currentTrackRef.current;
      if (!audio.getAttribute('src') || !track) return;
      if (shouldRetry(audio.error?.code, r.started)) {
        recover();
        return;
      }
      // A file that can't be played at all (missing, gone, not audio): the one
      // after it plays (before it, when "previous" led here), as long as there
      // is one and the failures don't run on; else the player stops at it, with
      // the play button back. It never played, so no listen was counted for it
      if (!cannotPlay(audio.error?.code, r.started)) return;
      failedInRow.current += 1;
      const q = queueInfo.current;
      const step = stepRef.current;
      const skipped = isPlayingRef.current && skipAfterFailure(failedInRow.current, q.length, q.at, q.repeat, step);
      window.clearTimeout(failureTimer.current);
      setFailure({ title: track.title, skipped: skipped ? step : null, inRow: failedInRow.current });
      failureTimer.current = window.setTimeout(() => setFailure(null), 6000);
      if (skipped) skipRef.current?.(step);
      else setIsPlaying(false);
    });

    // Waiting for data that doesn't come, without an error: some browsers wait
    // for good on a connection that is gone. The sign: a track that was playing
    // stands still, and no data at all has come in for a while (a slow
    // connection that still brings some is left to go on)
    let lastData = 0;
    audio.addEventListener('progress', () => { lastData = Date.now(); });
    const watchStall = () => {
      if (!isPlayingRef.current || !r.started || r.stallTimer || r.broken) return;
      const at = audio.currentTime;
      const check = () => {
        r.stallTimer = 0;
        if (!isPlayingRef.current || audio.paused || Math.abs(audio.currentTime - at) >= 0.5) return;
        if (Date.now() - lastData < STALL_MS) {
          r.stallTimer = window.setTimeout(check, STALL_MS);
          return;
        }
        recover();
      };
      r.stallTimer = window.setTimeout(check, STALL_MS);
    };
    audio.addEventListener('waiting', watchStall);
    audio.addEventListener('stalled', watchStall);

    // Back online: what stopped for the connection goes on at once
    const onOnline = () => {
      if (!r.broken || !isPlayingRef.current) return;
      r.attempts = 0;
      reload();
    };
    window.addEventListener('online', onOnline);

    return () => {
      window.removeEventListener('online', onOnline);
      clearRecoveryTimers();
      window.clearTimeout(failureTimer.current);
      r.reload = null;
      audio.pause();
      audio.src = '';
    };
  }, []);

  // When track changes, update audio src
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    
    addToRecent(currentTrack);

    // Another track: nothing of the last one's dropped connection
    clearRecoveryTimers();
    Object.assign(recovery.current, { position: 0, resumeAt: null, started: false, broken: false, attempts: 0 });
    audio.src = currentTrack.audioUrl;
    audio.load();
    if (isPlaying) {
      audio.play().catch(e => {
        if (refusedToPlay(e)) setIsPlaying(false);
        else console.log('Audio play error:', e);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack]);

  // Play/pause control
  useEffect(() => {
    const audio = audioRef.current;
    isPlayingRef.current = isPlaying;
    if (!audio || !currentTrack) return;
    const r = recovery.current;
    if (isPlaying) {
      // Stopped by a dropped connection: an element in that state doesn't play
      // again by itself, so the file is read again, from where it was
      if (r.broken || (audio.error && r.started)) {
        r.attempts = 0;
        r.reload?.();
      } else {
        audio.play().catch(e => {
          if (refusedToPlay(e)) setIsPlaying(false);
          else console.log('Audio play error:', e);
        });
      }
    } else {
      window.clearTimeout(r.retryTimer);
      r.retryTimer = 0;
      audio.pause();
    }
  }, [isPlaying, currentTrack]);

  // Volume/mute control. Muting sets the element's own "muted": iPhones and
  // iPads let no page set the volume, but they do let it mute
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = isMuted;
    audio.volume = volume;
  }, [volume, isMuted]);

  // When shuffle toggles or the queue changes, shuffle once: the current track
  // first, the rest in a random order that then stays (re-shuffling on every
  // track change made "next" a different track each time it was looked at)
  const currentIndexRef = useRef(currentIndex);
  // Kept after each draw (before the shuffle below reads it), never during one
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  });
  useEffect(() => {
    if (isShuffle && queue.length > 0) {
      const at = currentIndexRef.current;
      const shuffled = queue.filter((_, i) => i !== at);
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      setShuffledQueue(at >= 0 ? [queue[at], ...shuffled] : shuffled);
    } else {
      setShuffledQueue([]);
    }
  }, [isShuffle, queue]);

  const activeQueue = isShuffle && shuffledQueue.length > 0 ? shuffledQueue : queue;
  const activeIndex = activeQueue.findIndex(t => t.id === currentTrack?.id);
  useEffect(() => {
    queueInfo.current = { length: activeQueue.length, at: activeIndex, repeat: isRepeat };
  });

  const seekTo = (time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const r = recovery.current;
    r.position = time;
    // Its connection dropped: the file is read again from there (now if it is
    // meant to play, else when play is pressed)
    if (r.broken || (audio.error && r.started)) {
      r.broken = true;
      if (isPlaying) {
        r.attempts = 0;
        r.reload?.();
      }
      return;
    }
    audio.currentTime = time;
  };

  // The same track again from its start: a queue of one repeated, or "previous"
  // on the first track. Setting it as the current track again would change
  // nothing (it is the same), so the element itself goes back to 0 and plays
  const restart = (countAgain: boolean) => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (countAgain) countedTrackIdRef.current = null;
    seekTo(0);
    if (isPlayingRef.current && audio.paused && !recovery.current.broken) {
      audio.play().catch(e => { if (refusedToPlay(e)) setIsPlaying(false); });
    }
    setIsPlaying(true);
  };

  // A track, a list, the buttons, a headset, the lock screen: a choice of
  // theirs, so a new count of tracks in a row that could not be played (the
  // steps past such tracks keep counting, so they stop after MAX_SKIPS)
  const chosen = (step: Step) => {
    failedInRow.current = 0;
    stepRef.current = step;
  };

  const playTrack = (given: Track) => {
    const track = asTrack(given);
    chosen('next');
    setCurrentTrack(track);
    setIsPlaying(true);
    if (!queue.find(t => t.id === track.id)) {
      setQueue([track]);
      setCurrentIndex(0);
    } else {
      setCurrentIndex(queue.findIndex(t => t.id === track.id));
    }
  };

  const playQueue = (given: Track[], startIndex: number = 0) => {
    const tracks = given.map(asTrack);
    chosen('next');
    setQueue(tracks);
    setCurrentIndex(startIndex);
    setCurrentTrack(tracks[startIndex]);
    setIsPlaying(true);
  };

  const addToQueue = (track: Track) => {
    setQueue(prevQueue => [...prevQueue, asTrack(track)]);
  };

  // One step on in the queue (a choice, or past a track that cannot be played)
  const stepNext = () => {
    stepRef.current = 'next';
    if (activeQueue.length === 0) return;
    const at = nextIndex(activeQueue.length, activeIndex, isRepeat);
    if (at === null) {
      setIsPlaying(false);
      return;
    }
    const nextTrack = activeQueue[at];
    // A queue of one, repeated: it plays again (a new listen, as each round of a longer queue)
    if (nextTrack.id === currentTrack?.id) {
      restart(true);
      return;
    }
    setCurrentTrack(nextTrack);
    setCurrentIndex(queue.findIndex(t => t.id === nextTrack.id));
    setIsPlaying(true);
  };

  // One step back
  const stepPrevious = () => {
    stepRef.current = 'previous';
    if (activeQueue.length === 0) return;
    const at = previousIndex(activeQueue.length, activeIndex, isRepeat);
    if (at === null) return;
    const prevTrack = activeQueue[at];
    // The first track: it starts over (it did nothing before)
    if (prevTrack.id === currentTrack?.id) {
      restart(false);
      return;
    }
    setCurrentTrack(prevTrack);
    setCurrentIndex(queue.findIndex(t => t.id === prevTrack.id));
    setIsPlaying(true);
  };

  // "Next" and "previous" as they are pressed (and the next track when one ends)
  const playNext = () => {
    chosen('next');
    stepNext();
  };
  const playPrevious = () => {
    chosen('previous');
    stepPrevious();
  };

  useEffect(() => {
    playNextRef.current = playNext;
    skipRef.current = (step) => (step === 'previous' ? stepPrevious() : stepNext());
  });

  const togglePlayPause = () => {
    if (currentTrack) {
      setIsPlaying(prev => !prev);
    }
  };

  // From the system's controls too (a headset, the lock screen): "play" plays
  // even when the state already says it does (the element paused on its own)
  const setPlaying = (playing: boolean) => {
    const audio = audioRef.current;
    if (playing && isPlayingRef.current && audio?.paused && currentTrackRef.current && !recovery.current.broken) {
      audio.play().catch(e => { if (refusedToPlay(e)) setIsPlaying(false); });
    }
    setIsPlaying(playing);
  };

  const toggleShuffle = () => setIsShuffle(!isShuffle);
  const toggleRepeat = () => setIsRepeat(!isRepeat);
  const toggleNowPlaying = () => setContextView(prev => prev === 'now-playing' ? null : 'now-playing');
  const toggleQueue = () => setContextView(prev => prev === 'queue' ? 'now-playing' : 'queue');
  const toggleLyrics = () => setLyricsOpen(open => !open);

  return (
    <PlayerContext.Provider
      value={{
        currentTrack,
        isPlaying,
        queue,
        recentTracks,
        recentLoaded,
        clearRecent,
        activeQueue,
        isShuffle,
        isRepeat,
        duration,
        audioRef,
        volume,
        isMuted,
        playTrack,
        playQueue,
        addToQueue,
        playNext,
        playPrevious,
        togglePlayPause,
        setPlaying,
        seekTo,
        setVolume,
        setIsMuted,
        toggleShuffle,
        toggleRepeat,
        contextView,
        toggleNowPlaying,
        toggleQueue,
        lyricsOpen,
        toggleLyrics,
        failure,
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const context = useContext(PlayerContext);
  if (context === undefined) {
    throw new Error('usePlayer must be used within a PlayerProvider');
  }
  return context;
}
