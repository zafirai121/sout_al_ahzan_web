"use client";

// The player along the bottom of every page: what is playing (its title and
// reciter open their pages), the controls and the time, and on the far side
// download, the side panels and the volume. The keyboard's space bar and the
// computer's own media keys and controls work it too.

import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
  CircleArrowDown, Headphones, Heart, ListMusic, LoaderCircle, MicVocal, Pause, Play, Repeat, Shuffle,
  SkipBack, SkipForward, SquarePlay, Volume1, Volume2, VolumeX,
} from 'lucide-react';
import { usePlayer } from '@/context/PlayerContext';
import { usePlaylists } from '@/context/PlaylistContext';
import { supabase } from '@/lib/supabase';
import { getTrackData } from '@/utils/data_mapper';
import { downloadSaid, downloadTrack } from '@/utils/download';
import { thumb } from '@/utils/image';
import { paletteStyle, usePalette } from '@/utils/palette';
import { hasNext as leadsOn, positionState, stoppedAfterFailures } from '@/lib/player_rules';
import { countOf, MINUTES, SECONDS } from '@/utils/plural';
import { DbAudioTrack, Track } from '@/types';
import './player.css';

const POPULAR_COLS = 'id,title,reciter_name,reciter_id,file_url,image_url,category,album,duration,listen_count';
let popularQueueCache: Track[] | null = null;

// Whether this browser lets a page set the volume: iPhones and iPads don't
// (their own buttons do), so the slider is not offered there, only mute
let volumeWorks: boolean | null = null;
const canSetVolume = () => {
  if (volumeWorks === null) {
    try {
      const probe = new Audio();
      probe.volume = 0.5;
      volumeWorks = Math.abs(probe.volume - 0.5) < 0.01;
    } catch {
      volumeWorks = true;
    }
  }
  return volumeWorks;
};
const noChange = () => () => {};

const clock = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

// The time for screen readers: "3 دقائق و12 ثانية"
const spoken = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (!m) return countOf(s, SECONDS);
  return rest ? `${countOf(m, MINUTES)} و${countOf(rest, SECONDS)}` : countOf(m, MINUTES);
};

/**
 * A native slider (keyboard and screen readers work), filled from the left.
 * A drag is let go however it ends: released, cancelled by the system, or
 * the slider left (a release outside it may never reach it).
 */
function Slider({ value, max, label, valueText, onInput, onCommit, className = '' }: {
  value: number;
  max: number;
  label: string;
  valueText?: string;
  onInput: (value: number) => void;
  onCommit?: () => void;
  className?: string;
}) {
  const fill = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <input
      type="range"
      className={`player-range ${className}`}
      min={0}
      max={max || 1}
      step="any"
      value={Math.min(value, max || 1)}
      onChange={e => onInput(Number(e.target.value))}
      onPointerUp={onCommit}
      onPointerCancel={onCommit}
      onLostPointerCapture={onCommit}
      onMouseUp={onCommit}
      onTouchEnd={onCommit}
      onBlur={onCommit}
      onKeyUp={onCommit}
      aria-label={label}
      aria-valuetext={valueText}
      style={{ '--fill': `${fill}%` } as React.CSSProperties}
    />
  );
}

export default function PlayerBar() {
  const player = usePlayer();
  const {
    currentTrack, isPlaying, togglePlayPause, toggleShuffle, isShuffle,
    playPrevious, playNext, playQueue, activeQueue, toggleRepeat, isRepeat, contextView,
    toggleNowPlaying, toggleQueue, lyricsOpen, toggleLyrics, duration, audioRef, volume, isMuted, seekTo, setVolume, setIsMuted, failure,
  } = player;
  const { toggleLike, isLiked } = usePlaylists();
  const volumeAdjustable = useSyncExternalStore(noChange, canSetVolume, () => true);
  const playerPalette = usePalette(currentTrack?.imageUrl);

  const [time, setTime] = useState(0);
  // A drag of the position, for the track it was made on (another track
  // starting meanwhile doesn't take it)
  const [scrub, setScrub] = useState<{ id: string; at: number } | null>(null);
  const [buffering, setBuffering] = useState(false);
  const [failed, setFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [startingPopular, setStartingPopular] = useState(false);
  const [note, setNote] = useState('');

  // The audio element tells the time a few times a second: enough for a bar
  // this wide, and the page is not redrawn 60 times a second for it
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const tick = () => {
      setTime(audio.currentTime);
      // The system's "now playing" shows where it is, and lets it be moved
      const state = positionState(audio.duration, audio.currentTime, audio.playbackRate);
      if (state && 'mediaSession' in navigator && navigator.mediaSession.setPositionState) {
        try { navigator.mediaSession.setPositionState(state); } catch { /* not offered here */ }
      }
    };
    const start = () => { setFailed(false); setBuffering(true); setTime(0); };
    const wait = () => setBuffering(true);
    const ready = () => setBuffering(false);
    const fail = () => { if (audio.getAttribute('src')) { setBuffering(false); setFailed(true); } };
    const events: [string, () => void][] = [
      ['timeupdate', tick], ['seeked', tick], ['loadstart', start], ['waiting', wait],
      ['playing', ready], ['canplay', ready], ['pause', ready], ['error', fail],
    ];
    events.forEach(([name, fn]) => audio.addEventListener(name, fn));
    tick();
    return () => events.forEach(([name, fn]) => audio.removeEventListener(name, fn));
    // The element is made by the provider, after this component's first effects
  }, [audioRef, currentTrack?.id]);

  // The computer's own media keys and the system's "now playing" controls
  // The player as last drawn, for the system's controls (kept after each draw, never during it)
  const latest = useRef(player);
  useLayoutEffect(() => {
    latest.current = player;
  });
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;
    const art = currentTrack.imageUrl ? thumb(currentTrack.imageUrl, 512) : undefined;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: 'صوت الأحزان',
      artwork: art ? [{ src: art, sizes: '512x512' }] : [],
    });
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => latest.current.setPlaying(true)],
      ['pause', () => latest.current.setPlaying(false)],
      ['previoustrack', () => latest.current.playPrevious()],
      // At the end of the queue "next" leads nowhere: it doesn't stop what plays
      ['nexttrack', () => {
        const p = latest.current;
        if (leadsOn(p.activeQueue.length, p.activeQueue.findIndex(t => t.id === p.currentTrack?.id), p.isRepeat)) p.playNext();
      }],
      ['seekto', d => { if (d.seekTime != null) latest.current.seekTo(d.seekTime); }],
    ];
    for (const [action, handler] of handlers) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* not offered here */ }
    }
  }, [currentTrack]);
  useEffect(() => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = currentTrack ? (isPlaying ? 'playing' : 'paused') : 'none';
  }, [isPlaying, currentTrack]);

  // Space plays and pauses, unless typing or on a control that space presses
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, button, a, [contenteditable="true"], [role="button"], [role="slider"]')) return;
      if (!latest.current.currentTrack) return;
      e.preventDefault();
      latest.current.togglePlayPause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const say = (text: string) => {
    setNote(text);
    window.setTimeout(() => setNote(n => (n === text ? '' : n)), 4000);
  };

  const startPopular = async () => {
    if (startingPopular) return;
    if (popularQueueCache && popularQueueCache.length > 0) {
      playQueue(popularQueueCache, 0);
      return;
    }
    setStartingPopular(true);
    try {
      const { data } = await supabase
        .from('audio_library')
        .select(POPULAR_COLS)
        .order('listen_count', { ascending: false, nullsFirst: false })
        .limit(20);
      const playable = ((data as DbAudioTrack[] | null) ?? [])
        .map(getTrackData)
        .filter(t => Boolean(t.audioUrl));
      if (playable.length > 0) {
        popularQueueCache = playable;
        playQueue(playable, 0);
      }
    } catch (err) {
      console.warn('Quick-play popular tracks failed:', err);
    } finally {
      setStartingPopular(false);
    }
  };

  if (!currentTrack) {
    return (
      <footer className="player player--empty" aria-label="المشغّل">
        <div className="player-empty-inner">
          <span className="player-empty-icon" aria-hidden="true">
            <Headphones size={18} />
          </span>
          <p className="player-empty-text">اختر قصيدة لتبدأ الاستماع</p>
          <button
            type="button"
            className="player-empty-cta"
            onClick={startPopular}
            disabled={startingPopular}
          >
            {startingPopular
              ? <LoaderCircle size={14} className="player-spin" aria-hidden="true" />
              : <Play size={14} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
            <span>{startingPopular ? 'جارٍ التحميل…' : 'شغّل من الأكثر استماعاً'}</span>
          </button>
        </div>
      </footer>
    );
  }

  const dragged = scrub && scrub.id === currentTrack.id ? scrub.at : null;
  const shown = dragged ?? time;
  const liked = isLiked(currentTrack.id);
  const at = activeQueue.findIndex(t => t.id === currentTrack.id);
  const hasNext = leadsOn(activeQueue.length, at, isRepeat);
  const hasPrevious = activeQueue.length > 1;
  const level = isMuted ? 0 : volume;
  const reciterHref = currentTrack.reciterId
    ? `/reciter?id=${currentTrack.reciterId}`
    : `/search?q=${encodeURIComponent(currentTrack.artist)}`;

  const commitScrub = () => {
    if (scrub == null) return;
    setScrub(null);
    if (dragged == null) return; // made on a track that has since ended
    seekTo(dragged);
    setTime(dragged);
  };
  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    setNote('جارٍ التنزيل…');
    const result = await downloadTrack(currentTrack.audioUrl, `${currentTrack.title} - ${currentTrack.artist}`);
    setDownloading(false);
    say(downloadSaid(result));
  };
  // A track passed over: said until the next one has been playing a moment
  // (the one after it, or the one before it when "previous" led to it)
  const passedOver = failure?.skipped
    ? `تعذّر تشغيل «${failure.title}»، فانتقل المشغّل إلى المقطع ${failure.skipped === 'previous' ? 'السابق' : 'التالي'}.`
    : '';
  // Stopped after several in a row could not be played: said as such
  const stoppedAfterRow = failure && !failure.skipped && failure.inRow > 1 ? stoppedAfterFailures(failure.inRow) : '';

  return (
    <footer className="player player--tinted" aria-label="المشغّل" style={paletteStyle(playerPalette)}>
      <div className="player-now">
        <Link href={`/track?id=${currentTrack.id}`} prefetch={false} className="player-cover" tabIndex={-1} aria-hidden="true">
          <img src={thumb(currentTrack.imageUrl || '/cover-placeholder.svg', 112)} alt="" width={56} height={56} />
        </Link>
        <div className="player-text">
          <Link href={`/track?id=${currentTrack.id}`} prefetch={false} className="player-title">{currentTrack.title}</Link>
          <Link href={reciterHref} prefetch={false} className="player-artist">{currentTrack.artist}</Link>
        </div>
        <button
          type="button"
          className={`player-btn${liked ? ' is-on' : ''}`}
          onClick={() => toggleLike(currentTrack)}
          aria-pressed={liked}
          aria-label={liked ? 'إزالة من المفضلة' : 'أضف إلى المفضلة'}
          title={liked ? 'إزالة من المفضلة' : 'أضف إلى المفضلة'}
        >
          <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
        </button>
      </div>

      <div className="player-center">
        {/* Left to right, as in every music player (and the phone app) */}
        <div className="player-controls" dir="ltr">
          <button type="button" className={`player-btn${isShuffle ? ' is-on' : ''}`} onClick={toggleShuffle} aria-pressed={isShuffle} aria-label="تشغيل عشوائي" title="تشغيل عشوائي">
            <Shuffle size={18} />
          </button>
          <button type="button" className="player-btn" onClick={playPrevious} disabled={!hasPrevious} aria-label="السابق" title="السابق">
            <SkipBack size={18} fill="currentColor" />
          </button>
          <button
            type="button"
            className={`player-play${buffering && isPlaying ? ' is-buffering' : ''}`}
            onClick={togglePlayPause}
            aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
            title={isPlaying ? 'إيقاف مؤقت (مسافة)' : 'تشغيل (مسافة)'}
          >
            {isPlaying ? <Pause size={18} fill="currentColor" strokeWidth={0} /> : <Play size={18} fill="currentColor" strokeWidth={0} />}
          </button>
          <button type="button" className="player-btn" onClick={playNext} disabled={!hasNext} aria-label="التالي" title="التالي">
            <SkipForward size={18} fill="currentColor" />
          </button>
          <button type="button" className={`player-btn${isRepeat ? ' is-on' : ''}`} onClick={toggleRepeat} aria-pressed={isRepeat} aria-label="تكرار القائمة" title="تكرار القائمة">
            <Repeat size={18} />
          </button>
        </div>
        <div className="player-progress" dir="ltr">
          <span className="player-time">{clock(shown)}</span>
          <Slider
            className="player-seek"
            value={shown}
            max={duration}
            label="موضع التشغيل"
            valueText={`${spoken(shown)} من ${spoken(duration)}`}
            onInput={v => setScrub({ id: currentTrack.id, at: v })}
            onCommit={commitScrub}
          />
          <span className="player-time">{clock(duration)}</span>
        </div>
        <p className="player-status" role="status">
          {failed ? stoppedAfterRow || 'تعذّر تشغيل هذا المقطع. جرّب مقطعاً آخر أو أعد المحاولة لاحقاً.' : passedOver || note}
        </p>
      </div>

      <div className="player-extras">
        <button type="button" className="player-btn" onClick={download} disabled={downloading} aria-label="تنزيل المقطع" title="تنزيل المقطع">
          {downloading ? <LoaderCircle size={18} className="player-spin" /> : <CircleArrowDown size={18} />}
        </button>
        <button type="button" className={`player-btn${lyricsOpen ? ' is-on' : ''}`} onClick={toggleLyrics} aria-pressed={lyricsOpen} aria-label={lyricsOpen ? 'إخفاء الكلمات' : 'إظهار الكلمات'} title={lyricsOpen ? 'إخفاء الكلمات' : 'الكلمات'}>
          <MicVocal size={18} />
        </button>
        <button type="button" className={`player-btn${contextView === 'now-playing' ? ' is-on' : ''}`} onClick={toggleNowPlaying} aria-pressed={contextView === 'now-playing'} aria-label="لوحة المقطع الحالي" title="لوحة المقطع الحالي">
          <SquarePlay size={18} />
        </button>
        <button type="button" className={`player-btn${contextView === 'queue' ? ' is-on' : ''}`} onClick={toggleQueue} aria-pressed={contextView === 'queue'} aria-label="قائمة الانتظار" title="قائمة الانتظار">
          <ListMusic size={18} />
        </button>
        <div className="player-volume" dir="ltr">
          <button type="button" className="player-btn" onClick={() => setIsMuted(!isMuted)} aria-label={isMuted ? 'إلغاء الكتم' : 'كتم الصوت'} title={isMuted ? 'إلغاء الكتم' : 'كتم الصوت'}>
            {level === 0 ? <VolumeX size={18} /> : level < 0.5 ? <Volume1 size={18} /> : <Volume2 size={18} />}
          </button>
          {volumeAdjustable ? (
            <Slider
              className="player-level"
              value={level}
              max={1}
              label="مستوى الصوت"
              valueText={`${Math.round(level * 100)}٪`}
              onInput={v => { setVolume(v); if (v > 0 && isMuted) setIsMuted(false); }}
            />
          ) : null}
        </div>
      </div>
    </footer>
  );
}
