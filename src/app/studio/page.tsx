"use client";

// /studio — the admin's lyrics studio, made for a phone and installed on it as
// an app of its own (layout.tsx, public/studio-manifest.json). The reciters in
// a row of square cards; a reciter's tracks under them (or those found by
// name); a track opens with its player on top and its words below:
//
//   «الكلمات»   the words, pasted from the web (a Google search is a tap away);
//               words pasted with their times ("[01:05] …", as Gemini's app
//               gives them) are timed from those: «خذ التوقيت من النص», then
//               reviewed, without hearing the track from the start;
//               «أرسل إلى Gemini» sends the track to be timed in the background
//               (/api/lyrics-queue), so the admin goes on to the next: it is
//               found under «جاهزة للمراجعة» when timed. «وقّت الآن وانتظر»
//               has Gemini time it while the admin waits (lib/studio_gemini.ts);
//               either way the lines are kept for everyone at once and put up
//               for review
//   «التوقيت»   played (sped up if wanted), «التالي» is tapped as each line
//               starts; a tap on a line stamps that line (a chorus sung again,
//               a line skipped); «تراجع» takes the last tap back and plays
//               again from a little before it
//   «المراجعة»  every stamp in the order sung, the one sung now lit as it
//               plays: tapped as its line starts to move it there, heard
//               again, moved a fifth of a second either way, or taken away
//
// «حفظ» keeps the words and their timing for everyone (/api/lyrics-timing,
// which checks again that the caller is the admin); work not yet kept stays
// on the phone meanwhile. The timing itself: lib/studio_timing.ts.

import React, { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowRight, Check, ClipboardPaste, Clock, Download, Hand, Hourglass, LoaderCircle, Minus, Pause, Play, Plus, RotateCcw, RotateCw, Search, Sparkles,
  Trash2, Undo2,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { isOwner } from '@/lib/release_settings';
import { supabase } from '@/lib/supabase';
import { SignInButtons } from '@/components/me/Me';
import { activeLine, lyricsSearchUrl, readLyrics, requestLyrics, submitLyrics } from '@/lib/synced_lyrics';
import {
  carryStamps, clock, FIRST_SPEED, lineCount, linesOf, nextLine, NUDGE, nudge, Speed, SPEEDS, Stamp, stamp, stampsOf, studioWords,
  tapTime, timedText, trackSeconds, undoTarget, untimed, without,
} from '@/lib/studio_timing';
import { GEMINI_SAID, GeminiCalls, GeminiError, timeWithGemini } from '@/lib/studio_gemini';
import {
  findTracks, QUEUE_SAID, QUEUE_WHY, QueueEntry, QueueError, QueueState, queueTrack, readQueue, readReciters, readReciterTracks,
  readStudioTrack, readTracks, SAVE_SAID, SaveError, saveTiming, StudioReciter, StudioTrack, StudioTrackFull, unqueue,
} from '@/lib/studio_data';
import { matchesArabic } from '@/utils/arabic_search';
import { formatDuration } from '@/utils/data_mapper';
import { COVER_PLACEHOLDER, thumb } from '@/utils/image';
import './studio.css';

// Arabic digits, whatever the browser's own choice for Arabic
const ar = new Intl.NumberFormat('ar-u-nu-arab');

// What stays on the phone (never needed: each read and write may fail)
const store = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* private window or storage full: the work still goes on */
    }
  },
  drop(key: string) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* as above */
    }
  },
};
const SPEED_KEY = 'studio:speed';
const RECITER_KEY = 'studio:reciter';
const draftKey = (id: number) => `studio:draft:${id}`;

type Draft = { text: string; stamps: Stamp[] };
function readDraft(id: number): Draft | null {
  try {
    const draft = JSON.parse(store.get(draftKey(id)) || 'null');
    if (typeof draft?.text !== 'string' || !Array.isArray(draft.stamps)) return null;
    const stamps = draft.stamps.filter((s: Stamp) => Number.isInteger(s?.line) && s.line >= 0 && typeof s.time === 'number' && s.time >= 0);
    return { text: draft.text, stamps };
  } catch {
    return null;
  }
}

function readSpeed(): Speed {
  const saved = Number(store.get(SPEED_KEY));
  return (SPEEDS as readonly number[]).includes(saved) ? (saved as Speed) : FIRST_SPEED;
}

const token = async () => (await supabase.auth.getSession()).data.session?.access_token ?? '';

// Whether the track open now was opened from the list here (back goes back to
// it, where it was), or straight from a link (back opens the list instead of
// leaving the studio)
let openedFromList = false;

// Gemini's timing, through the site's own lyrics calls
const GEMINI_CALLS: GeminiCalls = {
  submit: (trackId, accessToken, text) => submitLyrics(trackId, accessToken, text),
  request: requestLyrics,
  read: readLyrics,
  wait: (ms) => new Promise((done) => window.setTimeout(done, ms)),
};

// The browser's offer to install (kept by the root layout's <head> script)
type InstallPrompt = { prompt: () => void; userChoice: Promise<unknown> };
const installPrompt = () => (window as unknown as { __installPrompt?: InstallPrompt | null }).__installPrompt ?? null;
const onInstallReady = (changed: () => void) => {
  window.addEventListener('install-ready', changed);
  return () => window.removeEventListener('install-ready', changed);
};
const standalone = () => window.matchMedia('(display-mode: standalone)').matches;
const onDisplayMode = (changed: () => void) => {
  const query = window.matchMedia('(display-mode: standalone)');
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};

function InstallButton() {
  const ready = useSyncExternalStore(onInstallReady, () => Boolean(installPrompt()), () => false);
  if (!ready) return null;
  const install = async () => {
    const offer = installPrompt();
    if (!offer) return;
    offer.prompt();
    await offer.userChoice.catch(() => null);
    (window as unknown as { __installPrompt?: null }).__installPrompt = null;
    window.dispatchEvent(new Event('install-ready'));
  };
  return (
    <button type="button" className="studio-install" onClick={install}>
      <Download size={16} aria-hidden="true" />
      ثبّت الاستوديو
    </button>
  );
}

function InstallHint() {
  const installed = useSyncExternalStore(onDisplayMode, standalone, () => true);
  if (installed) return null;
  return (
    <p className="studio-hint">
      لتثبيت الاستوديو على هاتفك كتطبيق مستقل: افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».
    </p>
  );
}

export default function StudioPage() {
  return (
    <Suspense fallback={<div className="studio"><p className="studio-note" role="status">جارٍ التحميل…</p></div>}>
      <Studio />
    </Suspense>
  );
}

function Studio() {
  const { user, loading } = useAuth();
  const params = useSearchParams();
  const asked = params.get('track');
  const id = asked && /^\d{1,12}$/.test(asked) ? Number(asked) : null;

  if (loading) {
    return <div className="studio"><p className="studio-note" role="status">جارٍ التحميل…</p></div>;
  }
  if (!user || !isOwner(user)) {
    return (
      <div className="studio">
        <div className="studio-gate">
          <img src="/studio-192.png" alt="" width={88} height={88} loading="eager" />
          <h1>استوديو الكلمات</h1>
          {user ? (
            <p role="alert">هذه الأداة للمدير فقط.</p>
          ) : (
            <>
              <p>سجّل الدخول بحساب المدير لمزامنة كلمات القصائد.</p>
              <div className="studio-gate-actions"><SignInButtons /></div>
            </>
          )}
        </div>
      </div>
    );
  }
  return id ? <Editor key={id} id={id} /> : <Home />;
}

// ─── The reciters and their tracks ─────────────────────────────────────────

type Filter = 'all' | 'untimed' | 'manual';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'الكل' },
  { key: 'untimed', label: 'غير متزامنة' },
  { key: 'manual', label: 'يدوية' },
];

function Home() {
  const router = useRouter();
  const [reciters, setReciters] = useState<StudioReciter[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<number | null>(() => Number(store.get(RECITER_KEY)) || null);
  const [tracks, setTracks] = useState<{ of: number; list: StudioTrack[] | null } | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; list: StudioTrack[] } | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [queue, setQueue] = useState<{ entries: QueueEntry[]; tracks: Map<number, StudioTrack> } | null>(null);
  const [queueRound, setQueueRound] = useState(0);

  // The tracks sent to Gemini: read as the studio opens and comes back to the
  // screen, and every minute while some still wait
  useEffect(() => {
    let live = true;
    (async () => {
      const entries = await readQueue(await token());
      if (!live || !entries) return;
      const tracks = await readTracks(entries.map((e) => e.id)).catch(() => [] as StudioTrack[]);
      if (live) setQueue({ entries, tracks: new Map(tracks.map((t) => [t.id, t])) });
    })();
    return () => {
      live = false;
    };
  }, [queueRound]);
  const waiting = queue?.entries.filter((e) => e.state === 'waiting').length ?? 0;
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setQueueRound((n) => n + 1);
    };
    document.addEventListener('visibilitychange', again);
    const timer = waiting ? window.setInterval(again, 60 * 1000) : 0;
    return () => {
      document.removeEventListener('visibilitychange', again);
      if (timer) window.clearInterval(timer);
    };
  }, [waiting]);
  const queuedAs = useMemo(() => new Map(queue?.entries.map((e) => [e.id, e.state]) ?? []), [queue]);

  useEffect(() => {
    let live = true;
    readReciters()
      .then((list) => live && setReciters(list))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [attempt]);

  const reciter = reciters?.find((r) => r.id === picked) ?? null;
  useEffect(() => {
    if (!reciter) return;
    let live = true;
    readReciterTracks(reciter)
      .then((list) => live && setTracks({ of: reciter.id, list }))
      .catch(() => live && setTracks({ of: reciter.id, list: null }));
    return () => {
      live = false;
    };
  }, [reciter]);

  // Tracks found by name, a moment after the typing stops
  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) return;
    let live = true;
    const wait = setTimeout(() => {
      findTracks(q)
        .then((list) => live && setFound({ q, list }))
        .catch(() => live && setFound({ q, list: [] }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [q]);

  const pick = (r: StudioReciter) => {
    setPicked(r.id);
    store.set(RECITER_KEY, String(r.id));
  };
  const open = (t: StudioTrack) => {
    openedFromList = true;
    router.push(`/studio?track=${t.id}`);
  };

  const shownReciters = useMemo(
    () => (reciters && q ? reciters.filter((r) => matchesArabic(r.name, q)) : reciters),
    [reciters, q],
  );
  const searching = q.length >= 2;
  const list = searching ? (found?.q === q ? found.list : null) : tracks?.of === picked ? tracks.list : null;
  const listFailed = !searching && tracks?.of === picked && tracks.list === null;
  const filtered = list?.filter((t) => (filter === 'all' ? true : filter === 'manual' ? t.timed === 'manual' : !t.timed)) ?? null;

  return (
    <div className="studio">
      <div className="studio-home">
        <header className="studio-top">
          <img src="/studio-192.png" alt="" width={40} height={40} loading="eager" />
          <div>
            <h1>استوديو الكلمات</h1>
            <p>زامِن كلمات القصائد مع صوت الرادود</p>
          </div>
          <InstallButton />
        </header>

        <label className="studio-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث عن رادود أو قصيدة"
            aria-label="ابحث عن رادود أو قصيدة"
          />
        </label>

        {queue && !searching ? (
          <section className="studio-queue" aria-label="المرسلة إلى Gemini">
            {QUEUE_GROUPS.map(({ state, label, hint }) => {
              const group = queue.entries.filter((e) => e.state === state && queue.tracks.has(e.id));
              if (!group.length) return null;
              return (
                <div key={state} className={`studio-queue-group is-${state}`}>
                  <div className="studio-tracks-head">
                    <h2>{label}</h2>
                    <span>{ar.format(group.length)}</span>
                  </div>
                  {hint ? <p className="studio-hint">{hint}</p> : null}
                  <ul className="studio-track-list">
                    {group.map((e) => (
                      <li key={e.id}>
                        <TrackRow track={queue.tracks.get(e.id)!} withReciter onOpen={open} chip={<QueueChip state={e.state} />} />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        ) : null}

        <section aria-label="الرواديد">
          {failed ? (
            <div className="studio-note" role="alert">
              <p>تعذّر جلب الرواديد. تحقق من الاتصال.</p>
              <button type="button" className="studio-btn" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>حاول مجدداً</button>
            </div>
          ) : !shownReciters ? (
            <p className="studio-note" role="status">جارٍ تحميل الرواديد…</p>
          ) : !shownReciters.length ? (
            <p className="studio-note">لا رادود بهذا الاسم.</p>
          ) : (
            <div className="studio-reciters">
              {shownReciters.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`studio-reciter${r.id === picked && !searching ? ' is-on' : ''}`}
                  aria-pressed={r.id === picked && !searching}
                  onClick={() => {
                    pick(r);
                    setQuery('');
                  }}
                >
                  <img src={thumb(r.image, 88) || COVER_PLACEHOLDER} alt="" loading="lazy" width={88} height={88} />
                  <span>{r.name}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="studio-tracks" aria-label="المقاطع">
          {searching || reciter ? (
            <div className="studio-tracks-head">
              <h2>{searching ? `نتائج «${q}»` : `مقاطع ${reciter?.name}`}</h2>
              {list ? <span>{ar.format(filtered?.length ?? 0)}</span> : null}
            </div>
          ) : null}
          {searching || reciter ? (
            <div className="studio-chips" role="group" aria-label="عرض">
              {FILTERS.map((f) => (
                <button key={f.key} type="button" className={`studio-chip${filter === f.key ? ' is-on' : ''}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                  {f.label}
                </button>
              ))}
            </div>
          ) : null}
          {!searching && !reciter ? (
            reciters?.length ? <p className="studio-note">اختر رادوداً لتظهر مقاطعه.</p> : null
          ) : listFailed ? (
            <p className="studio-note" role="alert">تعذّر جلب المقاطع. حاول مجدداً.</p>
          ) : !filtered ? (
            <p className="studio-note" role="status">جارٍ التحميل…</p>
          ) : !filtered.length ? (
            <p className="studio-note">لا مقاطع هنا.</p>
          ) : (
            <ul className="studio-track-list">
              {filtered.map((t) => {
                const state = queuedAs.get(t.id);
                return (
                  <li key={t.id}>
                    <TrackRow track={t} withReciter={searching} onOpen={open} chip={state ? <QueueChip state={state} /> : <TimedChip timed={t.timed} />} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <InstallHint />
      </div>
    </div>
  );
}

const QUEUE_GROUPS: { state: QueueState; label: string; hint?: string }[] = [
  { state: 'done', label: 'جاهزة للمراجعة' },
  { state: 'waiting', label: 'بانتظار Gemini', hint: 'يوقّتها Gemini في الخلفية واحداً بعد الآخر، خلال دقائق من إرسالها.' },
  { state: 'failed', label: 'تعذّر توقيتها' },
];

function TrackRow({ track, withReciter, onOpen, chip }: { track: StudioTrack; withReciter: boolean; onOpen: (t: StudioTrack) => void; chip: React.ReactNode }) {
  return (
    <button type="button" className="studio-track" onClick={() => onOpen(track)}>
      <img src={thumb(track.image, 52) || COVER_PLACEHOLDER} alt="" loading="lazy" width={52} height={52} />
      <span className="studio-track-text">
        <span className="studio-track-title">{track.title}</span>
        <span className="studio-track-meta">
          {withReciter && track.reciter ? <span>{track.reciter}</span> : null}
          {formatDuration(track.duration) ? <span dir="ltr">{formatDuration(track.duration)}</span> : null}
        </span>
      </span>
      {chip}
    </button>
  );
}

function QueueChip({ state }: { state: QueueState }) {
  if (state === 'done') return <span className="studio-timed is-ready">جاهزة</span>;
  if (state === 'failed') return <span className="studio-timed is-failed">تعذّر</span>;
  return <span className="studio-timed is-waiting">بالانتظار</span>;
}

function TimedChip({ timed }: { timed: StudioTrack['timed'] }) {
  if (timed === 'manual') return <span className="studio-timed is-manual">يدوية</span>;
  if (timed) return <span className="studio-timed is-auto">Gemini</span>;
  return <span className="studio-timed">غير متزامنة</span>;
}

// ─── One track: its player, words and timing ────────────────────────────────

type Tab = 'words' | 'timing' | 'review';
type Change = { stamps: Stamp[]; at: number };
type GeminiState = null | { status: 'working' } | { status: 'ok'; lines: number } | { status: 'error'; error: GeminiError };

function Editor({ id }: { id: number }) {
  const router = useRouter();
  const [track, setTrack] = useState<StudioTrackFull | 'missing' | 'failed' | null>(null);
  const [raw, setRaw] = useState('');
  const [stamps, setStamps] = useState<Stamp[]>([]);
  const [history, setHistory] = useState<Change[]>([]);
  const [tab, setTab] = useState<Tab>('timing');
  const [dirty, setDirty] = useState(false);
  const [restored, setRestored] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<'' | 'ok' | SaveError>('');
  const [gemini, setGemini] = useState<GeminiState>(null);
  const [waited, setWaited] = useState(0);
  const working = gemini?.status === 'working';
  // Sent to Gemini to be timed in the background: how it stands (null: not sent)
  const [queued, setQueued] = useState<QueueEntry | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<'' | QueueError>('');

  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [length, setLength] = useState(0);
  const [speed, setSpeed] = useState<Speed>(readSpeed);
  const [audioFailed, setAudioFailed] = useState(false);

  // The stamps as they are this instant: two taps in one frame both count
  const current = useRef<Stamp[]>([]);
  useEffect(() => {
    current.current = stamps;
  }, [stamps]);
  // Nothing is changed by hand while Gemini times the words
  const busy = useRef(false);
  useEffect(() => {
    busy.current = working;
  }, [working]);

  // How long Gemini has been at it; closing the page meanwhile is asked about
  useEffect(() => {
    if (!working) return;
    const started = Date.now();
    const timer = window.setInterval(() => setWaited((Date.now() - started) / 1000), 1000);
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', stay);
    };
  }, [working]);

  useEffect(() => {
    let live = true;
    readStudioTrack(id)
      .then((t) => {
        if (!live) return;
        if (!t) return setTrack('missing');
        const draft = readDraft(id);
        const text = draft?.text ?? t.lyrics;
        const { units } = studioWords(text);
        setTrack(t);
        setRaw(text);
        const first = draft ? draft.stamps.filter((s) => s.line < units.length) : stampsOf(t.lines, units);
        setStamps(first);
        setRestored(Boolean(draft));
        // Work under way goes on; timed lines are checked; else the words come first
        setTab(!units.length ? 'words' : draft ? 'timing' : first.length ? 'review' : 'words');
      })
      .catch(() => live && setTrack('failed'));
    token()
      .then(readQueue)
      .then((entries) => {
        if (live && entries) setQueued(entries.find((e) => e.id === id) ?? null);
      });
    return () => {
      live = false;
    };
  }, [id]);

  const words = useMemo(() => studioWords(raw), [raw]);
  const units = words.units;
  // Words pasted with the time of each line: timed from those, up to the track's end
  const trackEnd = typeof track === 'object' && track ? trackSeconds(track.duration) : null;
  const pasted = useMemo(() => timedText(raw, length || trackEnd), [raw, length, trackEnd]);
  const pastedBanner = useRef<HTMLDivElement>(null);
  const hasTimes = Boolean(pasted);
  useEffect(() => {
    if (hasTimes && tab === 'words') pastedBanner.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [hasTimes, tab]);

  // Work not yet kept stays on the phone
  useEffect(() => {
    if (dirty) store.set(draftKey(id), JSON.stringify({ text: raw, stamps }));
  }, [dirty, id, raw, stamps]);

  // The track's time, a tenth of a second at most behind, while it plays
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const t = audio.current?.currentTime ?? 0;
      setNow((was) => (Math.abs(was - t) >= 0.1 ? t : was));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // The screen stays on while it plays
  useEffect(() => {
    const wake = (navigator as unknown as { wakeLock?: { request: (kind: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    if (!playing || !wake) return;
    let live = true;
    let lock: { release: () => Promise<void> } | null = null;
    const take = () => {
      wake.request('screen').then((l) => {
        if (live) lock = l;
        else l.release().catch(() => {});
      }).catch(() => {});
    };
    take();
    const back = () => {
      if (document.visibilityState === 'visible') take();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', back);
      lock?.release().catch(() => {});
    };
  }, [playing]);

  useEffect(() => {
    const a = audio.current;
    if (a) {
      a.defaultPlaybackRate = speed;
      a.playbackRate = speed;
      a.preservesPitch = true;
    }
    store.set(SPEED_KEY, String(speed));
  }, [speed, track]);

  const at = tapTime(now, speed);
  const next = nextLine(stamps, at, units.length);
  const lines = useMemo(() => linesOf(stamps, units), [stamps, units]);
  const sung = activeLine(lines, now);
  const sungLine = sung >= 0 ? stamps[sung]?.line ?? -1 : -1;
  const missing = useMemo(() => untimed(stamps, units.length).length, [stamps, units.length]);

  // The next line to tap kept in sight
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (tab !== 'timing') return;
    list.current?.querySelector('.is-next')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [next, tab]);

  // The line sung now kept in sight while the review plays
  const stampList = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (tab !== 'review' || !playing) return;
    stampList.current?.querySelector('.is-sung')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [sung, tab, playing]);

  const buzz = () => {
    try {
      navigator.vibrate?.(12);
    } catch {
      /* no vibration on this device */
    }
  };

  const play = () => {
    audio.current?.play().catch(() => setAudioFailed(true));
  };
  const seekTo = (t: number) => {
    const a = audio.current;
    if (!a) return;
    a.currentTime = Math.max(0, Math.min(t, Number.isFinite(a.duration) ? a.duration : t));
    setNow(a.currentTime);
  };

  /** A change to the stamps that «تراجع» can take back; [when]: where it was made in the track */
  const apply = (changed: Stamp[], when: number) => {
    const was = current.current;
    if (changed === was || busy.current) return;
    current.current = changed;
    setStamps(changed);
    setHistory((h) => [...h.slice(-199), { stamps: was, at: when }]);
    setDirty(true);
    setSaved('');
  };

  // [tappedAt]: the tap's own time (its event's timeStamp)
  const lastTap = useRef(-Infinity);
  const tapNext = (tappedAt: number) => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) return play();
    // A double tap is one tap
    if (tappedAt - lastTap.current < 250) return;
    lastTap.current = tappedAt;
    const when = tapTime(a.currentTime, a.playbackRate);
    const line = nextLine(current.current, when, units.length);
    if (line < 0) return;
    apply(stamp(current.current, line, when), when);
    buzz();
  };

  // A line tapped: the time is taken when the finger lands, the tap counted
  // when it lifts (a finger that scrolls the list taps nothing)
  const pressed = useRef<{ line: number; at: number } | null>(null);
  const pressLine = (line: number) => {
    const a = audio.current;
    pressed.current = a && !a.paused ? { line, at: tapTime(a.currentTime, a.playbackRate) } : null;
  };
  const tapLine = (line: number) => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) {
      // Paused: heard again from where it was stamped
      const first = current.current.find((s) => s.line === line);
      if (first) seekTo(first.time - 1);
      else setNote('لم يُوقَّت هذا السطر بعد. شغّل المقطع واضغط عليه عند سماعه.');
      return;
    }
    const when = pressed.current?.line === line ? pressed.current.at : tapTime(a.currentTime, a.playbackRate);
    pressed.current = null;
    apply(stamp(current.current, line, when), when);
    buzz();
  };

  // In review: a line tapped as it starts is moved to that moment (no further
  // than the lines either side of it); paused, it is heard from a second before
  const pressedStamp = useRef<{ i: number; at: number } | null>(null);
  const pressStamp = (i: number) => {
    const a = audio.current;
    pressedStamp.current = a && !a.paused ? { i, at: tapTime(a.currentTime, a.playbackRate) } : null;
  };
  const tapStamp = (i: number) => {
    const a = audio.current;
    const s = current.current[i];
    if (!a || !s) return;
    if (a.paused) {
      seekTo(s.time - 1);
      return play();
    }
    const when = pressedStamp.current?.i === i ? pressedStamp.current.at : tapTime(a.currentTime, a.playbackRate);
    pressedStamp.current = null;
    apply(nudge(current.current, i, when - s.time), when);
    buzz();
  };

  const undo = () => {
    const last = history[history.length - 1];
    if (!last || busy.current) return;
    setHistory((h) => h.slice(0, -1));
    current.current = last.stamps;
    setStamps(last.stamps);
    setDirty(true);
    setSaved('');
    seekTo(undoTarget(last.at));
  };

  // On a computer: space for «التالي», backspace for «تراجع»
  const keys = useRef({ tapNext, undo });
  useEffect(() => {
    keys.current = { tapNext, undo };
  });
  useEffect(() => {
    if (tab !== 'timing') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select')) return;
      if (e.key === ' ') {
        e.preventDefault();
        keys.current.tapNext(e.timeStamp);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        keys.current.undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);

  const changeWords = (text: string) => {
    const after = studioWords(text).units;
    const carried = carryStamps(current.current, units, after);
    current.current = carried.stamps;
    setRaw(text);
    setStamps(carried.stamps);
    setHistory([]);
    setDirty(true);
    setSaved('');
    setNote(carried.dropped ? `حُذف توقيت ${ar.format(carried.dropped)} من الأسطر لأنها تغيّرت.` : '');
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) return setNote('الحافظة فارغة. انسخ الكلمات أولاً.');
      if (raw.trim() && !window.confirm('هل تستبدل النص الحالي بما في الحافظة؟')) return;
      changeWords(text);
    } catch {
      setNote('لم يُسمح بقراءة الحافظة. اضغط مطوّلاً في الحقل واختر «لصق».');
    }
  };

  const discardDraft = () => {
    if (typeof track !== 'object' || !track) return;
    store.drop(draftKey(id));
    const fresh = stampsOf(track.lines, studioWords(track.lyrics).units);
    current.current = fresh;
    setRaw(track.lyrics);
    setStamps(fresh);
    setHistory([]);
    setDirty(false);
    setRestored(false);
  };

  const save = async () => {
    if (words.problem) {
      setTab('words');
      return setSaved(words.problem === 'text too long' ? 'long' : 'short');
    }
    if (!lines.length) return;
    if (missing && !window.confirm(`لم يُوقَّت ${ar.format(missing)} من الأسطر، ولن تظهر في العرض المتزامن. هل تحفظ؟`)) return;
    setSaving(true);
    const result = await saveTiming(await token(), id, words.text, lines);
    setSaving(false);
    if (!result.ok) return setSaved(result.error);
    store.drop(draftKey(id));
    setDirty(false);
    setRestored(false);
    setGemini(null);
    setQueued(null);
    setSaved('ok');
    setTrack((t) => (t && typeof t === 'object' ? { ...t, timed: 'manual', lyrics: words.text, lines: result.lines } : t));
  };

  // The times written in the words taken as the timing: the words become
  // their lines (each once), and every line sung is stamped when it says
  const takeTimes = () => {
    if (!pasted || working) return;
    if (current.current.length && !window.confirm('سيستبدل التوقيت المأخوذ من النص توقيت السطور الحالي. هل تتابع؟')) return;
    current.current = pasted.stamps;
    setRaw(pasted.text);
    setStamps(pasted.stamps);
    setHistory([]);
    setDirty(true);
    setSaved('');
    setGemini(null);
    const left = pasted.beyond ? `، وتُرك ${lineCount(pasted.beyond, ar.format)} وقتها بعد نهاية المقطع` : '';
    setNote(`أُخذ توقيت ${lineCount(pasted.stamps.length, ar.format)} من النص${left}. الأوقات المكتوبة تقريبية: اضغط على وقت أي سطر لتسمعه، وأصلح ما لا يطابق، ثم اضغط «حفظ».`);
    setTab('review');
  };

  // Sent to Gemini to be timed in the background: the admin goes on to the
  // next track meanwhile, and finds this one under «جاهزة للمراجعة»
  const sendToGemini = async () => {
    if (typeof track !== 'object' || !track || working || sending) return;
    if (words.problem) {
      setTab('words');
      return setSaved(words.problem === 'text too long' ? 'long' : 'short');
    }
    if (current.current.length && !window.confirm('سيستبدل Gemini توقيت السطور الحالي حين يصل دوره. هل ترسله؟')) return;
    const text = words.text;
    const newText = text !== studioWords(track.lyrics).text;
    setSaved('');
    setNote('');
    setGemini(null);
    setSent('');
    setSending(true);
    const result = await queueTrack(await token(), id, text);
    setSending(false);
    if (!result.ok) return setSent(result.error);
    // As the track is kept now: the words sent, and the lines timed for them unless they are new
    const fresh = stampsOf(newText ? [] : track.lines, studioWords(text).units);
    current.current = fresh;
    setStamps(fresh);
    setHistory([]);
    setDirty(false);
    setRestored(false);
    store.drop(draftKey(id));
    if (newText) setTrack((t) => (t && typeof t === 'object' ? { ...t, lyrics: text, lines: [], timed: null } : t));
    setQueued({ id, state: 'waiting', at: result.at });
  };

  // Off the list: sent by mistake, or Gemini's lines looked over and right
  const takeOff = async (thenBack: boolean) => {
    if (!(await unqueue(await token(), id))) return setSent('unavailable');
    setQueued(null);
    if (thenBack) back();
  };

  // Gemini times the words written; its lines are kept for everyone at once,
  // then put up for review here
  const askGemini = async () => {
    if (typeof track !== 'object' || !track || working) return;
    if (words.problem) {
      setTab('words');
      return setSaved(words.problem === 'text too long' ? 'long' : 'short');
    }
    if (current.current.length && !window.confirm('سيستبدل Gemini توقيت السطور الحالي. هل تتابع؟')) return;
    const sent = words.text;
    const sentUnits = units;
    const newText = sent !== studioWords(track.lyrics).text;
    setSaved('');
    setNote('');
    setWaited(0);
    setGemini({ status: 'working' });
    const result = await timeWithGemini(GEMINI_CALLS, await token(), id, sent, newText);
    if (!result.ok) {
      // The new words were kept before Gemini was asked: they are the track's now, not yet timed
      if (newText && result.error !== 'words' && result.error !== 'session') {
        setTrack((t) => (t && typeof t === 'object' ? { ...t, lyrics: sent, lines: [], timed: null } : t));
      }
      return setGemini({ status: 'error', error: result.error });
    }
    const fresh = stampsOf(result.lines, sentUnits);
    current.current = fresh;
    setStamps(fresh);
    setHistory([]);
    setDirty(false);
    setRestored(false);
    store.drop(draftKey(id));
    setTrack((t) => (t && typeof t === 'object' ? { ...t, timed: 'aligned_from_text', lyrics: sent, lines: result.lines } : t));
    setGemini({ status: 'ok', lines: fresh.length });
    setTab('review');
    // Timed here: nothing more for the background to do
    if (queued) {
      setQueued(null);
      unqueue(await token(), id);
    }
  };

  const back = () => {
    if (openedFromList) router.back();
    else router.replace('/studio');
    openedFromList = false;
  };

  if (track === null || track === 'missing' || track === 'failed') {
    return (
      <div className="studio">
        <div className="studio-home">
          <button type="button" className="studio-back" onClick={back}><ArrowRight size={20} aria-hidden="true" /> رجوع</button>
          <p className="studio-note" role={track ? 'alert' : 'status'}>
            {track === null ? 'جارٍ التحميل…' : track === 'missing' ? 'لم نجد هذا المقطع.' : 'تعذّر جلب المقطع. تحقق من الاتصال.'}
          </p>
        </div>
      </div>
    );
  }

  const shownSaved = saved === 'ok' ? 'حُفظت المزامنة، وتظهر الآن في الموقع والتطبيقات.' : saved ? SAVE_SAID[saved] : '';

  return (
    <div className="studio-editor">
      <header className="studio-bar">
        <button type="button" className="studio-icon-btn" onClick={back} aria-label="رجوع"><ArrowRight size={22} /></button>
        <div className="studio-bar-title">
          <h1>{track.title}</h1>
          <p>{track.reciter}</p>
        </div>
        <button
          type="button"
          className="studio-save"
          onClick={save}
          disabled={saving || working || !lines.length || (!dirty && (saved === 'ok' || gemini?.status === 'ok'))}
        >
          {saving ? <LoaderCircle size={18} className="studio-spin" aria-hidden="true" /> : <Check size={18} aria-hidden="true" />}
          {saving ? 'جارٍ الحفظ' : 'حفظ'}
        </button>
      </header>

      {shownSaved ? <p className={`studio-banner${saved === 'ok' ? ' is-ok' : ' is-error'}`} role={saved === 'ok' ? 'status' : 'alert'}>{shownSaved}</p> : null}
      {gemini?.status === 'working' ? (
        <p className="studio-banner is-working" role="status">
          <LoaderCircle size={18} className="studio-spin" aria-hidden="true" />
          <span>Gemini يستمع إلى المقطع ويوقّت السطور… <span dir="ltr">{clock(waited)}</span><br />ابقَ في هذه الصفحة حتى ينتهي.</span>
        </p>
      ) : gemini ? (
        <p className={`studio-banner${gemini.status === 'ok' ? ' is-ok' : ' is-error'}`} role={gemini.status === 'ok' ? 'status' : 'alert'}>
          {gemini.status === 'ok'
            ? `وقّت Gemini ${lineCount(gemini.lines, ar.format)} وحُفظت، وتظهر الآن في الموقع والتطبيقات. راجعها: شغّل المقطع وتابع السطر المضيء، وأصلح ما بدأ في غير وقته ثم اضغط «حفظ».`
            : GEMINI_SAID[gemini.error]}
          <button type="button" onClick={() => setGemini(null)}>حسناً</button>
        </p>
      ) : null}
      {sent ? (
        <p className="studio-banner is-error" role="alert">
          {QUEUE_SAID[sent]}
          <button type="button" onClick={() => setSent('')}>حسناً</button>
        </p>
      ) : null}
      {queued?.state === 'waiting' ? (
        <div className="studio-banner is-working is-stacked" role="status">
          <span className="studio-banner-text">
            <Hourglass size={18} aria-hidden="true" />
            <span>أُرسل إلى Gemini، ويوقّته في الخلفية خلال دقائق. انتقل إلى مقطع آخر إن شئت، وستجده في «جاهزة للمراجعة».</span>
          </span>
          <span className="studio-banner-actions">
            <button type="button" onClick={back}>إلى المقاطع</button>
            <button type="button" onClick={() => takeOff(false)}>ألغِ الإرسال</button>
          </span>
        </div>
      ) : queued?.state === 'done' && !gemini ? (
        <div className="studio-banner is-ok is-stacked" role="status">
          <span>
            {`وقّت Gemini ${queued.lines ? lineCount(queued.lines, ar.format) : 'السطور'} في الخلفية، وتظهر الآن في الموقع والتطبيقات. راجعها: شغّل المقطع وتابع السطر المضيء، وأصلح ما بدأ في غير وقته ثم اضغط «حفظ».`}
          </span>
          <span className="studio-banner-actions">
            <button type="button" className="studio-btn is-gold" onClick={() => takeOff(true)}><Check size={16} aria-hidden="true" /> التوقيت صحيح</button>
          </span>
        </div>
      ) : queued?.state === 'failed' ? (
        <div className="studio-banner is-error is-stacked" role="alert">
          <span>{QUEUE_WHY[queued.why ?? 'unavailable']}</span>
          <span className="studio-banner-actions">
            <button type="button" onClick={sendToGemini} disabled={sending || working}>أعد الإرسال</button>
            <button type="button" onClick={() => takeOff(false)}>أزِله من القائمة</button>
          </span>
        </div>
      ) : null}
      {restored ? (
        <p className="studio-banner" role="status">
          استُعيد عملك غير المحفوظ على هذا المقطع.
          <button type="button" onClick={discardDraft}>تجاهله</button>
        </p>
      ) : null}

      <section className="studio-player" aria-label="المشغّل">
        <audio
          ref={audio}
          src={track.fileUrl}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const a = e.currentTarget;
            setLength(Number.isFinite(a.duration) ? a.duration : 0);
            a.playbackRate = speed;
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            if (e.currentTarget.paused) setNow(e.currentTarget.currentTime);
          }}
          onError={() => setAudioFailed(true)}
        />
        <div className="studio-player-row">
          <img src={thumb(track.image, 56) || COVER_PLACEHOLDER} alt="" width={56} height={56} loading="eager" />
          <button type="button" className="studio-play" onClick={() => (playing ? audio.current?.pause() : play())} aria-label={playing ? 'إيقاف مؤقت' : 'تشغيل'}>
            {playing ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" />}
          </button>
          <div className="studio-time" dir="ltr">
            <input
              type="range"
              min={0}
              max={length || 0}
              step={0.1}
              value={Math.min(now, length || 0)}
              style={{ '--played': `${length ? Math.min(100, (now / length) * 100) : 0}%` } as React.CSSProperties}
              onChange={(e) => seekTo(Number(e.target.value))}
              aria-label="موضع التشغيل"
            />
            <span>{clock(now)} / {clock(length)}</span>
          </div>
        </div>
        <div className="studio-player-row is-tools">
          {/* As the site's player: time runs left to right */}
          <div className="studio-skips" dir="ltr">
            <button type="button" className="studio-skip" onClick={() => seekTo(now - 5)} aria-label="رجوع ٥ ثوانٍ"><RotateCcw size={16} aria-hidden="true" />5</button>
            <button type="button" className="studio-skip" onClick={() => seekTo(now + 10)} aria-label="تقديم ١٠ ثوانٍ"><RotateCw size={16} aria-hidden="true" />10</button>
          </div>
          <div className="studio-speeds" role="group" aria-label="سرعة التشغيل">
            {SPEEDS.map((s) => (
              <button key={s} type="button" className={`studio-chip${speed === s ? ' is-on' : ''}`} aria-pressed={speed === s} onClick={() => setSpeed(s)}>
                <span dir="ltr">{s}×</span>
              </button>
            ))}
          </div>
        </div>
        {audioFailed ? <p className="studio-banner is-error" role="alert">تعذّر تشغيل ملف المقطع.</p> : null}
      </section>

      <nav className="studio-tabs" aria-label="الأقسام">
        {([
          ['words', `الكلمات (${ar.format(units.length)})`],
          ['timing', 'التوقيت'],
          ['review', `المراجعة (${ar.format(stamps.length)})`],
        ] as [Tab, string][]).map(([key, label]) => (
          <button key={key} type="button" className={`studio-tab${tab === key ? ' is-on' : ''}`} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </nav>

      {note ? (
        <p className="studio-banner" role="status">
          {note}
          <button type="button" onClick={() => setNote('')}>حسناً</button>
        </p>
      ) : null}

      {tab === 'words' ? (
        <section className="studio-pane studio-words" aria-label="الكلمات">
          {pasted ? (
            <div className="studio-banner is-ok is-stacked" role="status" ref={pastedBanner}>
              <span className="studio-banner-text">
                <Clock size={18} aria-hidden="true" />
                <span>في النص {lineCount(pasted.lines, ar.format)} مع أوقاتها. خذ التوقيت منها بدل الاستماع إلى المقطع كله، ثم راجعه.</span>
              </span>
              <span className="studio-banner-actions">
                <button type="button" className="studio-btn is-gold" onClick={takeTimes} disabled={working}>
                  <Clock size={16} aria-hidden="true" /> خذ التوقيت من النص
                </button>
              </span>
            </div>
          ) : null}
          <textarea
            value={raw}
            readOnly={working}
            onChange={(e) => changeWords(e.target.value)}
            placeholder="الصق كلمات القصيدة هنا، كل شطر في سطر. ويُقبل نص فيه أوقات مثل [01:05] فيؤخذ التوقيت منها."
            aria-label="كلمات القصيدة"
          />
          <div className="studio-words-tools">
            <button type="button" className="studio-btn" onClick={paste} disabled={working}><ClipboardPaste size={16} aria-hidden="true" /> لصق</button>
            <a className="studio-btn" href={lyricsSearchUrl(track.title, track.reciter)} target="_blank" rel="noopener noreferrer">
              <Search size={16} aria-hidden="true" /> ابحث في جوجل
            </a>
          </div>
          {raw.trim() && words.problem ? <p className="studio-banner is-error" role="alert">النص قصير جداً. اكتب كلمات القصيدة كاملة.</p> : null}
          {units.length && !pasted ? (
            <>
              <TimeButtons
                onSend={sendToGemini}
                onNow={askGemini}
                onHand={() => setTab('timing')}
                working={working}
                sending={sending}
                waiting={queued?.state === 'waiting'}
              />
              <p className="studio-hint">
                «أرسل إلى Gemini»: يوقّت المقطع في الخلفية خلال دقائق وتنتقل أنت إلى مقطع آخر، ثم تجده في «جاهزة للمراجعة». وفي التوقيت اليدوي تضغط «التالي» عند بداية كل سطر.
              </p>
            </>
          ) : null}
        </section>
      ) : null}

      {tab === 'timing' ? (
        <>
          <section className="studio-pane" aria-label="التوقيت">
            {units.length ? (
              <>
                <p className="studio-hint">
                  {playing ? 'اضغط «التالي» عند بداية كل سطر، أو اضغط على السطر الذي يُنشد الآن (للردّة المكرّرة).' : 'شغّل المقطع ثم اضغط «التالي» عند بداية كل سطر. وأثناء الإيقاف: اضغط على سطر لتسمعه من وقته.'}
                </p>
                <ol className="studio-lines" ref={list}>
                  {units.map((unit, i) => {
                    const mine = stamps.filter((s) => s.line === i);
                    return (
                      <li key={i}>
                        <button
                          type="button"
                          className={`studio-line${i === next ? ' is-next' : ''}${i === sungLine ? ' is-sung' : ''}${mine.length ? ' is-timed' : ''}`}
                          onPointerDown={() => pressLine(i)}
                          onClick={() => tapLine(i)}
                        >
                          <span className="studio-line-text">{unit}</span>
                          {mine.length ? (
                            <span className="studio-line-time" dir="ltr">{clock(mine[0].time)}{mine.length > 1 ? ` ×${mine.length}` : ''}</span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </>
            ) : (
              <div className="studio-note">
                <p>لا كلمات لهذا المقطع بعد.</p>
                <button type="button" className="studio-btn is-gold" onClick={() => setTab('words')}>أضف الكلمات</button>
              </div>
            )}
          </section>
          {units.length ? (
            <div className="studio-dock">
              <button type="button" className="studio-undo" onClick={undo} disabled={working || !history.length}>
                <Undo2 size={20} aria-hidden="true" />
                تراجع
              </button>
              <button
                type="button"
                className="studio-next"
                onPointerDown={(e) => {
                  // The moment the finger lands, not when it lifts
                  if (e.pointerType !== 'mouse' || e.button === 0) {
                    e.preventDefault();
                    tapNext(e.timeStamp);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    tapNext(e.timeStamp);
                  }
                }}
                disabled={working || (playing && next < 0)}
              >
                {!playing ? <><Play size={22} fill="currentColor" aria-hidden="true" /> تشغيل</> : next < 0 ? 'انتهت الأسطر' : 'التالي'}
                <span className="studio-count">{ar.format(units.length - missing)} من {ar.format(units.length)}</span>
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === 'review' ? (
        <section className="studio-pane" aria-label="المراجعة">
          {stamps.length ? (
            <p className="studio-hint">
              شغّل المقطع وتابع السطر المضيء. إن بدأ سطر في غير وقته فاضغط عليه لحظة بدايته ليُنقل إليها، أو حرّكه بـ − و+.
            </p>
          ) : null}
          {missing && units.length ? (
            <p className="studio-hint">لم يُوقَّت {ar.format(missing)} من {lineCount(units.length, ar.format)}، ولن تظهر في العرض المتزامن.</p>
          ) : null}
          {stamps.length ? (
            <ol className="studio-stamps" ref={stampList}>
              {stamps.map((s, i) => (
                <li key={`${s.line}-${s.time}-${i}`} className={i === sung ? 'is-sung' : ''}>
                  <button type="button" className="studio-stamp-time" onClick={() => { seekTo(s.time - 1); play(); }} aria-label={`اسمع من ${clock(s.time)}`}>
                    <Play size={12} fill="currentColor" aria-hidden="true" />
                    <span dir="ltr">{clock(s.time, true)}</span>
                  </button>
                  <button type="button" className="studio-stamp-text" onPointerDown={() => pressStamp(i)} onClick={() => tapStamp(i)} disabled={working}>
                    {units[s.line]}
                  </button>
                  <span className="studio-stamp-tools">
                    <button type="button" onClick={() => apply(nudge(current.current, i, -NUDGE), s.time)} disabled={working} aria-label="أبكر قليلاً"><Minus size={16} /></button>
                    <button type="button" onClick={() => apply(nudge(current.current, i, NUDGE), s.time)} disabled={working} aria-label="أخّر قليلاً"><Plus size={16} /></button>
                    <button type="button" onClick={() => apply(without(current.current, i), s.time)} disabled={working} aria-label="احذف هذا التوقيت"><Trash2 size={16} /></button>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <div className="studio-note">
              <p>{units.length ? 'لا توقيت بعد.' : 'لا كلمات لهذا المقطع بعد.'}</p>
              {units.length ? (
                <TimeButtons
                  onSend={sendToGemini}
                  onNow={askGemini}
                  onHand={() => setTab('timing')}
                  working={working}
                  sending={sending}
                  waiting={queued?.state === 'waiting'}
                />
              ) : (
                <button type="button" className="studio-btn is-gold" onClick={() => setTab('words')}>أضف الكلمات</button>
              )}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

/**
 * The ways to time the words: sent to Gemini (timed in the background while
 * the admin goes on), by hand, or Gemini's now while the admin waits
 */
function TimeButtons({ onSend, onNow, onHand, working, sending, waiting }: {
  onSend: () => void;
  onNow: () => void;
  onHand: () => void;
  working: boolean;
  sending: boolean;
  waiting: boolean;
}) {
  return (
    <div className="studio-time-block">
      <div className="studio-time-ways">
        <button type="button" className="studio-btn is-gold" onClick={onSend} disabled={working || sending || waiting}>
          {sending ? <LoaderCircle size={16} className="studio-spin" aria-hidden="true" /> : waiting ? <Hourglass size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
          {sending ? 'جارٍ الإرسال…' : waiting ? 'بانتظار Gemini' : 'أرسل إلى Gemini'}
        </button>
        <button type="button" className="studio-btn" onClick={onHand} disabled={working}>
          <Hand size={16} aria-hidden="true" /> توقيت يدوي
        </button>
      </div>
      <button type="button" className="studio-link" onClick={onNow} disabled={working || sending}>
        {working ? <><LoaderCircle size={14} className="studio-spin" aria-hidden="true" /> Gemini يوقّت الآن…</> : 'أو وقّت الآن وانتظر النتيجة هنا'}
      </button>
    </div>
  );
}
