"use client";

// /admin/lyrics — the admin's review of the words listeners sent from the
// lyrics view: each beside the track's words now, to edit, approve or reject;
// once approved, timed with the voice on the spot if the admin likes. Read
// and written through /api/lyrics-review, which checks again that the caller
// is the admin (anyone else is told so, and is shown nothing). Not listed for
// search engines (layout.tsx, robots.ts).

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, LoaderCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { isOwner } from '@/lib/release_settings';
import { supabase } from '@/lib/supabase';
import { PendingLyrics, readPending, reviewLyrics } from '@/lib/lyrics_review';
import { requestLyrics } from '@/lib/synced_lyrics';
import { MePage, SignInButtons } from '@/components/me/Me';
import './review.css';

const when = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' });

const REVIEW_SAID = {
  reviewed: 'راجعه مشرف آخر قبل قليل.',
  short: 'النص قصير جداً.',
  long: 'النص أطول من المسموح (٢٠٬٠٠٠ حرف).',
  unavailable: 'تعذّر الحفظ الآن. حاول بعد قليل.',
} as const;

const token = async () => (await supabase.auth.getSession()).data.session?.access_token ?? '';

export default function LyricsReviewPage() {
  const { user, loading } = useAuth();
  const admin = isOwner(user);
  const [items, setItems] = useState<PendingLyrics[] | null>(null);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!admin) return;
    let live = true;
    token().then(readPending).then((got) => {
      if (!live) return;
      if (got.ok) setItems(got.items);
      else setFailed(got.error === 'admin-only' ? 'هذه الصفحة للمدير فقط.' : 'تعذّر جلب القائمة الآن. حاول بعد قليل.');
    });
    return () => {
      live = false;
    };
  }, [admin, attempt]);

  const again = () => {
    setFailed('');
    setAttempt((n) => n + 1);
  };

  let body: React.ReactNode;
  if (loading) {
    body = <p className="review-note" role="status">جارٍ التحميل…</p>;
  } else if (!user) {
    body = (
      <div className="review-note">
        <p>سجّل الدخول بحساب المدير.</p>
        <div className="review-actions"><SignInButtons /></div>
      </div>
    );
  } else if (!admin) {
    body = <p className="review-note" role="alert">هذه الصفحة للمدير فقط.</p>;
  } else if (failed) {
    body = (
      <div className="review-note" role="alert">
        <p>{failed}</p>
        <button type="button" className="btn-outline" onClick={again}>حاول مجدداً</button>
      </div>
    );
  } else if (!items) {
    body = <p className="review-note" role="status">جارٍ التحميل…</p>;
  } else if (!items.length) {
    body = <p className="review-note" role="status">لا كلمات بانتظار المراجعة.</p>;
  } else {
    body = (
      <ol className="review-list">
        {items.map((item) => <ReviewCard key={item.id} item={item} />)}
      </ol>
    );
  }

  return (
    <MePage>
      <header className="info-hero">
        <span className="info-hero-ornament" aria-hidden="true" />
        <h1 className="info-title">مراجعة الكلمات</h1>
        <p className="info-lead">كلمات أرسلها المستمعون من نافذة الكلمات. عدّلها إن لزم، ثم اعتمدها أو ارفضها.</p>
      </header>
      {body}
    </MePage>
  );
}

/** One sending: the track's words now beside the words sent (editable), and what to do with it */
function ReviewCard({ item }: { item: PendingLyrics }) {
  const [text, setText] = useState(item.lyricsText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<null | 'approved' | 'rejected'>(null);
  const [sync, setSync] = useState<null | 'processing' | 'done' | 'failed'>(null);

  const review = async (action: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(true);
    setError('');
    const result = await reviewLyrics(await token(), item.id, action, action === 'approve' && text !== item.lyricsText ? text : undefined);
    setBusy(false);
    if (result.ok) setDone(result.status);
    else setError(REVIEW_SAID[result.error]);
  };

  const timeNow = async () => {
    setSync('processing');
    const got = await requestLyrics(String(item.trackId), await token(), text, true);
    setSync(got.status === 'done' && !got.kept ? 'done' : got.status === 'processing' ? 'processing' : 'failed');
  };

  const site = (() => {
    try {
      return item.sourceUrl ? new URL(item.sourceUrl).hostname : '';
    } catch {
      return '';
    }
  })();

  return (
    <li className={`review-card${done ? ` is-${done}` : ''}`}>
      <header className="review-card-head">
        <div>
          <h2><Link href={`/track?id=${item.trackId}`}>{item.title || `مقطع ${item.trackId}`}</Link></h2>
          <p>{item.reciter}{item.reciter ? ' · ' : ''}{when.format(new Date(item.createdAt))}</p>
        </div>
        {site ? (
          <a className="review-source" href={item.sourceUrl ?? undefined} target="_blank" rel="noopener noreferrer nofollow">
            <ExternalLink size={14} aria-hidden="true" />
            {site}
          </a>
        ) : null}
      </header>

      <div className="review-columns">
        <section aria-label="الكلمات الحالية">
          <h3>الكلمات الحالية</h3>
          {item.currentLyrics ? <p className="review-current">{item.currentLyrics}</p> : <p className="review-empty">لا كلمات لهذا المقطع.</p>}
        </section>
        <label>
          <h3>الكلمات المرسلة (يمكنك تعديلها)</h3>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} dir="rtl" maxLength={20000} disabled={Boolean(done)} />
        </label>
      </div>

      {error ? <p className="review-error" role="alert">{error}</p> : null}
      {done === 'rejected' ? <p className="review-result" role="status">رُفضت.</p> : null}
      {done === 'approved' ? (
        <div className="review-result" role="status">
          <p>
            {sync === 'processing' ? 'نزامن الكلمات مع صوت الرادود… قد يستغرق ذلك دقيقة أو دقيقتين.'
              : sync === 'done' ? 'اعتُمدت الكلمات وتمّت مزامنتها مع الصوت.'
                : sync === 'failed' ? 'اعتُمدت الكلمات، وتعذّرت مزامنتها الآن. تُزامَن عند أول فتح لها.'
                  : 'اعتُمدت الكلمات، وتُزامَن مع الصوت عند أول فتح لها.'}
          </p>
          {sync === null || sync === 'failed' ? (
            <button type="button" className="btn-gold" onClick={timeNow}>زامِن الآن</button>
          ) : sync === 'processing' ? <LoaderCircle size={20} className="review-spin" aria-hidden="true" /> : null}
        </div>
      ) : null}
      {!done ? (
        <div className="review-actions">
          <button type="button" className="btn-gold" disabled={busy} onClick={() => review('approve')}>اعتماد</button>
          <button type="button" className="btn-outline" disabled={busy} onClick={() => review('reject')}>رفض</button>
          {busy ? <LoaderCircle size={20} className="review-spin" aria-hidden="true" /> : null}
        </div>
      ) : null}
    </li>
  );
}
