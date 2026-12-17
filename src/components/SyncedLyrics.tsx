"use client";

// The synced lyrics, over the page while a track plays (the player's lyrics
// button opens and closes them): the line being sung lit in gold, a little
// larger, and kept in the middle; a click on any line plays from it.
//
// They are read from /api/lyrics (functions/api/lyrics.js): the words written
// for the track, never words heard by a machine. Written words not yet timed
// are timed for a signed-in listener on the spot (a minute or so, asked again
// every 4 seconds meanwhile) and kept for everyone after; meanwhile, and for a
// visitor (offered to sign in), the words are shown as written. A track with
// no words written says so, and nothing is asked.
//
// Above the words: where the timed lines came from, a Google search for the
// words, and «أضف أو صحّح الكلمات»: a signed-in listener's words go to the
// admin for review (/api/lyrics-submit); the admin's own are kept at once and
// timed again on the spot, and the admin may time the words written again,
// or time them by hand in the studio (/studio). Every word is shown as plain text.

import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle, PencilLine, RefreshCw, Search, Timer, X } from 'lucide-react';
import { Track } from '@/context/PlayerContext';
import { usePlayer } from '@/context/PlayerContext';
import { useAuth } from '@/context/AuthContext';
import { isOwner } from '@/lib/release_settings';
import { supabase } from '@/lib/supabase';
import { thumb } from '@/utils/image';
import { usePalette } from '@/utils/palette';
import {
  activeLine, BLOCKED_SAID, lyricsSearchUrl, LyricsState, readLyrics, requestLyrics, SOURCE_SAID, SUBMIT_SAID, submitLyrics,
} from '@/lib/synced_lyrics';
import AuthModal from '@/components/AuthModal';
import './synced-lyrics.css';

const POLL_MS = 4000;
/** Asked this many times (about 5 minutes) with no answer: said to be busy */
const MOST_POLLS = 75;
/** After the listener scrolls the words themselves, they are left there this long */
const HOLD_MS = 4000;

// For this visit: tracks whose lines were read, and the requests sent (one per
// track: closing the view and opening it again doesn't send another)
const known = new Map<string, LyricsState>();
const asked = new Set<string>();
const inFlight = new Map<string, Promise<LyricsState>>();

const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/**
 * What there is for [trackId], kept up to date while it is being written;
 * and a way to ask again (after "busy", once signed in, or after new words);
 * again(true): timed again even when they were (the admin's).
 */
function useLyrics(trackId: string): [LyricsState | null, (force?: boolean) => void] {
  const [state, setState] = useState<LyricsState | null>(
    () => known.get(trackId) ?? (inFlight.has(trackId) ? { status: 'processing', text: '' } : null),
  );
  const [attempt, setAttempt] = useState(0);
  const forceNext = useRef(false);
  const again = (force = false) => {
    asked.delete(trackId);
    known.delete(trackId);
    forceNext.current = force;
    setState(null);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    if (known.has(trackId)) return;
    let live = true;
    let timer = 0;
    let polls = 0;
    const show = (value: LyricsState) => {
      if (value.status === 'done') known.set(trackId, value);
      if (live) setState(value);
    };
    // The answer of our own request, when it comes: it settles what the polling hasn't
    const awaitAnswer = (request: Promise<LyricsState>) => {
      request.then((result) => {
        if (!live || result.status === 'processing') return;
        window.clearTimeout(timer);
        show(result);
      });
    };

    const ask = async (text: string, force = false) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!live) return;
      if (!session) return show({ status: 'blocked', reason: 'sign-in', text });
      if (session.user.is_anonymous) return show({ status: 'blocked', reason: 'guest', text });
      asked.add(trackId);
      show({ status: 'processing', text });
      const request = requestLyrics(trackId, session.access_token, text, force).then((result) => {
        inFlight.delete(trackId);
        if (result.status === 'done') known.set(trackId, result);
        return result;
      });
      inFlight.set(trackId, request);
      awaitAnswer(request);
      timer = window.setTimeout(poll, POLL_MS);
    };

    const poll = async () => {
      const got = await readLyrics(trackId);
      if (!live) return;
      const waiting = got.status === 'processing' || (got.status === 'none' && got.text !== '' && inFlight.has(trackId));
      if (waiting) {
        if (++polls > MOST_POLLS) return show({ status: 'blocked', reason: 'busy', text: got.text });
        show({ status: 'processing', text: got.text });
        timer = window.setTimeout(poll, POLL_MS);
        return;
      }
      // Only words someone wrote are timed
      if (got.status === 'none' && got.text && !asked.has(trackId)) return ask(got.text);
      show(got);
    };

    const force = forceNext.current;
    forceNext.current = false;
    const pending = inFlight.get(trackId);
    if (pending) {
      // Opened again while our request is on its way (already shown as such)
      awaitAnswer(pending);
      timer = window.setTimeout(poll, POLL_MS);
    } else if (force) {
      // Timed again from the words written now (the admin's)
      readLyrics(trackId).then((got) => {
        if (!live) return;
        const text = got.status === 'done' ? got.text ?? '' : got.text;
        if (text) ask(text, true);
        else show(got);
      });
    } else {
      poll();
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [trackId, attempt]);

  return [state, again];
}

export default function SyncedLyrics({ track, onSeek, onClose }: {
  track: Track;
  /** Plays from that second */
  onSeek: (time: number) => void;
  onClose: () => void;
}) {
  const { audioRef } = usePlayer();
  const { user } = useAuth();
  // Shown to the admin; the server checks again whatever the page says
  const admin = isOwner(user);
  const palette = usePalette(track.imageUrl);
  const [state, tryAgain] = useLyrics(track.id);
  const lines = state?.status === 'done' ? state.lines : null;
  const written = !state ? '' : state.status === 'done' ? state.text ?? '' : state.text;
  const [active, setActive] = useState(-1);
  const [held, setHeld] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [editing, setEditing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const holdTimer = useRef(0);

  // Which line is sung: read every frame while it plays (the element's own
  // time events come only four times a second), and at once after a seek
  useEffect(() => {
    const audio = audioRef.current;
    if (!lines || !audio) return;
    let frame = 0;
    const update = () => setActive(activeLine(lines, audio.currentTime));
    const loop = () => {
      update();
      frame = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(loop);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      update();
    };
    const events: [string, () => void][] = [['play', start], ['playing', start], ['pause', stop], ['seeked', update], ['timeupdate', update]];
    events.forEach(([name, fn]) => audio.addEventListener(name, fn));
    if (audio.paused) update();
    else start();
    return () => {
      cancelAnimationFrame(frame);
      events.forEach(([name, fn]) => audio.removeEventListener(name, fn));
    };
  }, [lines, audioRef]);

  // The words' form opens at its top
  useEffect(() => {
    if (editing && scroller.current) scroller.current.scrollTop = 0;
  }, [editing]);

  // The line sung kept in the middle, unless the listener is looking elsewhere
  // (or at the words' form); back from the form, it is found again
  useEffect(() => {
    const box = scroller.current;
    if (!box || active < 0 || held || editing) return;
    const line = box.querySelector<HTMLElement>(`[data-line="${active}"]`);
    if (!line) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.offsetHeight / 2, behavior: still ? 'auto' : 'smooth' });
  }, [active, held, editing]);

  useEffect(() => () => window.clearTimeout(holdTimer.current), []);
  const hold = () => {
    setHeld(true);
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => setHeld(false), HOLD_MS);
  };

  // Escape closes the words' form, else them (unless a sign-in window is open over them)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || signingIn) return;
      if (editing) setEditing(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, signingIn, editing]);

  let body: React.ReactNode;
  if (editing) {
    body = (
      <LyricsForm
        key={track.id}
        track={track}
        initialText={written}
        admin={admin}
        member={Boolean(user && !user.is_anonymous)}
        guest={Boolean(user?.is_anonymous)}
        onSignIn={() => setSigningIn(true)}
        onCancel={() => setEditing(false)}
        onApplied={() => {
          setEditing(false);
          tryAgain(true);
        }}
      />
    );
  } else if (!state) {
    body = (
      <div className="lyrics-skeleton" aria-hidden="true">
        {[72, 55, 80, 46, 66].map((w, i) => <span key={i} style={{ width: `${w}%` }} />)}
      </div>
    );
  } else if (lines) {
    body = (
      <>
        <ol className="lyrics-lines" aria-label={`كلمات ${track.title}`}>
          {lines.map((line, i) => (
            <li key={i}>
              <button
                type="button"
                data-line={i}
                className={`lyrics-line${i === active ? ' is-active' : i < active ? ' is-past' : ''}`}
                aria-current={i === active ? 'true' : undefined}
                onClick={() => {
                  setHeld(false);
                  onSeek(line.time);
                }}
                title={`استمع من ${clock(line.time)}`}
              >
                <span className="lyrics-words">{line.text}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="lyrics-credit">وُقّتت هذه الكلمات آلياً مع صوت الرادود، وقد يسبق السطرُ الصوتَ أو يتأخر عنه قليلاً.</p>
        {state?.status === 'done' && state.source === 'transcribed' ? (
          <p className="lyrics-credit">إن وجدت فيها خطأ فاضغط «أضف أو صحّح الكلمات» وأرسل النص الصحيح.</p>
        ) : null}
      </>
    );
  } else if (state.status === 'processing') {
    body = (
      <>
        <div className="lyrics-note" role="status">
          <LoaderCircle size={28} className="lyrics-spin" aria-hidden="true" />
          <p>نزامن الكلمات مع صوت الرادود…</p>
          <p className="lyrics-muted">قد يستغرق ذلك دقيقة أو دقيقتين، ويمكنك متابعة الاستماع. تُحفظ بعدها لكل المستمعين.</p>
        </div>
        {state.text ? (
          <section className="lyrics-plain" aria-labelledby="lyrics-plain-title">
            <h3 id="lyrics-plain-title">الكلمات</h3>
            <p>{state.text}</p>
          </section>
        ) : null}
      </>
    );
  } else if (state.status === 'none' && !state.text) {
    // Nobody wrote its words: there is nothing to time
    body = (
      <div className="lyrics-note" role="status">
        <p>لم تُكتب كلمات هذا المقطع بعد.</p>
        <p className="lyrics-muted">ابحث عنها في الويب، ثم أضفها هنا لتظهر وتتزامن مع صوت الرادود.</p>
        <button type="button" className="lyrics-action" onClick={() => setEditing(true)}>أضف الكلمات</button>
      </div>
    );
  } else {
    const said = state.status === 'blocked'
      ? BLOCKED_SAID[state.reason]
      : state.status === 'failed'
        ? 'تعذّرت مزامنة هذه الكلمات مع صوت المقطع.'
        : 'لم تُزامَن هذه الكلمات مع الصوت بعد.';
    const plain = 'text' in state ? state.text : '';
    body = (
      <>
        <div className="lyrics-note" role="status">
          <p>{said}</p>
          {state.status === 'blocked' && state.reason === 'sign-in' ? (
            <button type="button" className="lyrics-action" onClick={() => setSigningIn(true)}>تسجيل الدخول</button>
          ) : null}
          {state.status === 'blocked' && state.reason === 'busy' ? (
            <button type="button" className="lyrics-action" onClick={() => tryAgain()}>حاول مجدداً</button>
          ) : null}
        </div>
        {plain ? (
          <section className="lyrics-plain" aria-labelledby="lyrics-plain-title">
            <h3 id="lyrics-plain-title">الكلمات بلا توقيت</h3>
            <p>{plain}</p>
          </section>
        ) : null}
      </>
    );
  }

  return (
    <section
      className="lyrics-stage"
      dir="rtl"
      aria-labelledby="lyrics-title"
      style={palette ? ({ '--lyrics-tint': palette.main } as React.CSSProperties) : undefined}
    >
      <header className="lyrics-head">
        <img src={thumb(track.imageUrl || '/cover-placeholder.svg', 96)} alt="" width={48} height={48} loading="lazy" decoding="async" />
        <div className="lyrics-head-text">
          <h2 id="lyrics-title">الكلمات</h2>
          <p>{track.title} · {track.artist}</p>
        </div>
        <button type="button" className="lyrics-close" onClick={onClose} aria-label="إغلاق الكلمات" title="إغلاق (Esc)">
          <X size={22} />
        </button>
      </header>
      <div className="lyrics-tools">
        {lines && state?.status === 'done' && state.source ? (
          <span className={`lyrics-source is-${state.source}`}>{SOURCE_SAID[state.source]}</span>
        ) : null}
        <a className="lyrics-tool" href={lyricsSearchUrl(track.title, track.artist)} target="_blank" rel="noopener noreferrer">
          <Search size={16} aria-hidden="true" />
          ابحث في الويب عن الكلمات
        </a>
        <button type="button" className={`lyrics-tool${editing ? ' is-on' : ''}`} aria-expanded={editing} onClick={() => setEditing((on) => !on)}>
          <PencilLine size={16} aria-hidden="true" />
          أضف أو صحّح الكلمات
        </button>
        {admin && !editing ? (
          <a className="lyrics-tool" href={`/studio?track=${encodeURIComponent(track.id)}`}>
            <Timer size={16} aria-hidden="true" />
            مزامنة يدوية في الاستوديو
          </a>
        ) : null}
        {admin && written && !editing ? (
          <button
            type="button"
            className="lyrics-tool"
            disabled={state?.status === 'processing'}
            onClick={() => {
              // Lines timed by hand are not given to Gemini by a slip of the finger
              if (state?.status === 'done' && state.source === 'manual'
                && !window.confirm('هذه الكلمات مزامنة يدوياً. هل تريد استبدال توقيتها بتوقيت Gemini؟')) return;
              tryAgain(true);
            }}
          >
            <RefreshCw size={16} aria-hidden="true" />
            إعادة المزامنة من النص الحالي
          </button>
        ) : null}
        {state?.status === 'done' && state.kept ? (
          <p className="lyrics-tools-note" role="status">تعذّرت إعادة المزامنة الآن، وبقي التوقيت السابق.</p>
        ) : null}
      </div>
      <div
        className={`lyrics-scroller${lines && !editing ? ' has-lines' : ''}`}
        ref={scroller}
        onWheel={hold}
        onTouchMove={hold}
        onKeyDown={(e) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) hold(); }}
      >
        {body}
      </div>
      {signingIn ? (
        <AuthModal
          onClose={() => {
            setSigningIn(false);
            tryAgain();
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * «أضف أو صحّح الكلمات»: the words as plain text and, if they like, where
 * they were found. A visitor or a guest is asked to sign in first. A
 * listener's go to the admin for review; the admin's are kept at once
 * (onApplied: timed again from them).
 */
function LyricsForm({ track, initialText, admin, member, guest, onSignIn, onCancel, onApplied }: {
  track: Track;
  /** The words written now, to correct ('' when none) */
  initialText: string;
  admin: boolean;
  member: boolean;
  guest: boolean;
  onSignIn: () => void;
  onCancel: () => void;
  onApplied: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [source, setSource] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  if (!member) {
    return (
      <div className="lyrics-note" role="status">
        <p>{guest ? 'أنشئ حساباً لإضافة الكلمات أو تصحيحها.' : 'سجّل الدخول لإضافة الكلمات أو تصحيحها.'}</p>
        <p className="lyrics-muted">تصل الكلمات إلى المشرف، وتظهر للجميع بعد مراجعتها.</p>
        <button type="button" className="lyrics-action" onClick={onSignIn}>{guest ? 'إنشاء حساب' : 'تسجيل الدخول'}</button>
      </div>
    );
  }
  if (sent) {
    return (
      <div className="lyrics-note" role="status">
        <p>شكراً لك! وصلت الكلمات إلى المشرف.</p>
        <p className="lyrics-muted">تظهر للجميع بعد مراجعتها، ثم تُزامَن مع صوت الرادود.</p>
        <button type="button" className="lyrics-action" onClick={onCancel}>العودة إلى الكلمات</button>
      </div>
    );
  }

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    if (text.trim().length < 10) return setError(SUBMIT_SAID.short);
    if (source.trim() && !/^https?:\/\//i.test(source.trim())) return setError(SUBMIT_SAID.source);
    setSending(true);
    setError('');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      setSending(false);
      return setError(SUBMIT_SAID['sign-in']);
    }
    const result = await submitLyrics(track.id, session.access_token, text, source);
    setSending(false);
    if (!result.ok) return setError(SUBMIT_SAID[result.error]);
    if (result.status === 'applied') onApplied();
    else setSent(true);
  };

  return (
    <form className="lyrics-form" onSubmit={send} noValidate>
      <h3>{admin ? 'تعديل كلمات المقطع' : 'أضف أو صحّح الكلمات'}</h3>
      <p className="lyrics-muted">
        {admin
          ? 'تُحفظ الكلمات فوراً، ثم تُزامَن مع صوت الرادود من جديد.'
          : 'تصل الكلمات إلى المشرف، وتظهر للجميع بعد مراجعتها.'}
        {' '}اكتب كل بيت أو شطر في سطر، أو افصل بين الشطرين بـ ***.
      </p>
      <label className="lyrics-field">
        <span>الكلمات</span>
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError('');
          }}
          rows={12}
          maxLength={20000}
          dir="rtl"
          placeholder="الصق كلمات القصيدة هنا"
          required
        />
      </label>
      <label className="lyrics-field">
        <span>رابط المصدر (اختياري)</span>
        <input
          type="url"
          inputMode="url"
          dir="ltr"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setError('');
          }}
          maxLength={1000}
          placeholder="https://"
        />
      </label>
      {error ? <p className="lyrics-form-error" role="alert">{error}</p> : null}
      <div className="lyrics-form-actions">
        <button type="submit" className="lyrics-action" disabled={sending}>
          {sending ? <LoaderCircle size={18} className="lyrics-spin" aria-hidden="true" /> : null}
          {admin ? 'حفظ وإعادة المزامنة' : 'إرسال للمراجعة'}
        </button>
        <button type="button" className="lyrics-cancel" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}
