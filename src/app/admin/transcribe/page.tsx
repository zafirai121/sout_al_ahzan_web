"use client";

// /admin/transcribe — phase 1 of searching by a line of a poem: Gemini hears
// a few tracks (those whose words a person wrote, and the 20 most heard), one
// after another, and writes each distinct verse once, for search only; the
// page then works out how often a line typed finds its track, and how much
// the whole library's would take to keep. Through /api/admin/transcribe-pilot,
// which checks again that the caller is the admin (anyone else is told so,
// and is shown nothing). The answers stay in this browser; nothing is kept on
// the server. Not listed for search engines (layout.tsx, robots.ts).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { LoaderCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { isOwner } from '@/lib/release_settings';
import { supabase } from '@/lib/supabase';
import {
  FOUND_AT, Heard, HeardError, Kept, Library, PilotTrack, SHORT_QUERY_WORDS,
  clearKept, hearTrack, measureModel, readKept, readPilot, trackFound, writeKept,
} from '@/lib/transcribe_pilot';
import { MePage, SignInButtons } from '@/components/me/Me';
import './transcribe.css';

const token = async () => (await supabase.auth.getSession()).data.session?.access_token ?? '';

const NAMES: Record<string, string> = { 'gemini-3.5-flash-lite': 'Flash-Lite', 'gemini-3.5-flash': 'Flash' };
const nameOf = (model: string) => NAMES[model] ?? model;

const num = new Intl.NumberFormat('ar-u-nu-arab', { maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('ar-u-nu-arab', { maximumFractionDigits: 0 });
const pct = (x: number | null | undefined) => (x == null ? '—' : new Intl.NumberFormat('ar-u-nu-arab', { style: 'percent', maximumFractionDigits: 0 }).format(x));
const mb = (bytes: number | null | undefined) => (bytes == null ? '—' : `${num.format(bytes / 1e6)} ميغابايت`);
const clock = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');

const SAID: Record<HeardError, string> = {
  quota: 'انتهى حدّ Gemini لهذا النموذج الآن. أكمل لاحقاً أو غداً من حيث توقفت.',
  busy: 'كان Gemini مشغولاً.',
  failed: 'تعذّر سماعه.',
  'too long': 'المقطع أطول من المسموح.',
  file: 'ملف الصوت غير متاح.',
  'admin-only': 'هذه الصفحة للمدير فقط.',
  unavailable: 'تعذّر الاتصال الآن.',
};

type Failure = { error: HeardError; why?: string };
type Running = { model: string; id: number } | null;

export default function TranscribePilotPage() {
  const { user, loading } = useAuth();
  const admin = isOwner(user);
  const [tracks, setTracks] = useState<PilotTrack[] | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  // Read once on the first draw in the browser (nothing kept shows before the list comes)
  const [kept, setKept] = useState<Kept>(readKept);
  const keptNow = useRef(kept);
  const [failures, setFailures] = useState<Record<string, Failure>>({});
  const [running, setRunning] = useState<Running>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!admin) return;
    let live = true;
    token().then(readPilot).then((got) => {
      if (!live) return;
      if (got.ok) {
        setTracks(got.tracks);
        setLibrary(got.library);
        setModels(got.models);
      } else setFailed(got.error === 'admin-only' ? 'هذه الصفحة للمدير فقط.' : 'تعذّر جلب القائمة الآن. حاول بعد قليل.');
    });
    return () => {
      live = false;
    };
  }, [admin, attempt]);

  // Kept as soon as each answer comes, so a page closed half way loses nothing
  const keep = (model: string, id: number, heard: Heard) => {
    setKept((was) => {
      const next = { ...was, [model]: { ...(was[model] ?? {}), [id]: heard } };
      writeKept(next);
      keptNow.current = next;
      return next;
    });
  };

  const run = async (model: string) => {
    if (!tracks || running) return;
    const controller = new AbortController();
    stop.current = controller;
    setNote((n) => ({ ...n, [model]: '' }));
    const left = tracks.filter((t) => !keptNow.current[model]?.[t.id]);
    for (const t of left) {
      if (controller.signal.aborted) break;
      setRunning({ model, id: t.id });
      const got = await hearTrack(await token(), t.id, model, controller.signal);
      if (controller.signal.aborted) break;
      if (got.ok) {
        keep(model, t.id, got.heard);
        setFailures((f) => {
          const next = { ...f };
          delete next[`${model}:${t.id}`];
          return next;
        });
        continue;
      }
      setFailures((f) => ({ ...f, [`${model}:${t.id}`]: { error: got.error, why: got.why } }));
      if (got.error === 'quota' || got.error === 'admin-only') {
        setNote((n) => ({ ...n, [model]: SAID[got.error] }));
        break;
      }
      // Busy for a moment (a minute's requests, perhaps): a breath before the next
      if (got.error === 'busy' || got.error === 'unavailable') await new Promise((r) => setTimeout(r, 20000));
    }
    setRunning(null);
    stop.current = null;
  };

  const halt = () => {
    stop.current?.abort();
    setRunning(null);
  };

  const download = () => {
    const data = { at: new Date().toISOString(), foundAt: FOUND_AT, library, tracks, results: kept };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `transcribe-pilot-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const forget = () => {
    if (running || !window.confirm('مسح كل ما سمعه Gemini في هذه التجربة من هذا المتصفح؟')) return;
    clearKept();
    keptNow.current = {};
    setKept({});
    setFailures({});
  };

  const results = useMemo(() => {
    if (!tracks || !library) return [];
    return models.map((model) => {
      const other = models.find((m) => m !== model);
      return { model, m: measureModel({ tracks, heard: kept[model] ?? {}, other: other ? kept[other] ?? {} : {}, library }) };
    });
  }, [tracks, library, models, kept]);

  let body: React.ReactNode;
  if (loading) {
    body = <p className="tp-note" role="status">جارٍ التحميل…</p>;
  } else if (!user) {
    body = (
      <div className="tp-note">
        <p>سجّل الدخول بحساب المدير.</p>
        <div className="tp-actions"><SignInButtons /></div>
      </div>
    );
  } else if (!admin) {
    body = <p className="tp-note" role="alert">هذه الصفحة للمدير فقط.</p>;
  } else if (failed) {
    body = (
      <div className="tp-note" role="alert">
        <p>{failed}</p>
        <button type="button" className="btn-outline" onClick={() => { setFailed(''); setAttempt((n) => n + 1); }}>حاول مجدداً</button>
      </div>
    );
  } else if (!tracks || !library) {
    body = <p className="tp-note" role="status">جارٍ التحميل…</p>;
  } else {
    const written = tracks.filter((t) => t.lyrics).length;
    body = (
      <>
        <section className="tp-panel" aria-labelledby="tp-run">
          <h2 id="tp-run">التشغيل</h2>
          <p className="tp-muted">
            {whole.format(tracks.length)} مقطعاً: {whole.format(written)} لها كلمات مكتوبة، و{whole.format(tracks.length - written)} من الأكثر استماعاً.
            يُسمَع مقطع واحد في كل مرة، ويأخذ المقطع دقيقة أو دقيقتين. يمكنك الإيقاف والإكمال لاحقاً.
          </p>
          <div className="tp-models">
            {models.map((model) => {
              const done = tracks.filter((t) => kept[model]?.[t.id]).length;
              const busy = running?.model === model;
              return (
                <div key={model} className="tp-model">
                  <div className="tp-model-head">
                    <strong>{nameOf(model)}</strong>
                    <span>{whole.format(done)} من {whole.format(tracks.length)}</span>
                  </div>
                  <div className="tp-bar" aria-hidden="true"><span style={{ width: `${(done / tracks.length) * 100}%` }} /></div>
                  {busy ? (
                    <button type="button" className="btn-outline" onClick={halt}>
                      <LoaderCircle size={18} className="tp-spin" aria-hidden="true" />إيقاف
                    </button>
                  ) : (
                    <button type="button" className="btn-gold" disabled={Boolean(running) || done === tracks.length} onClick={() => run(model)}>
                      {done === tracks.length ? 'اكتمل' : done ? `أكمل بـ ${nameOf(model)}` : `ابدأ بـ ${nameOf(model)}`}
                    </button>
                  )}
                  {note[model] ? <p className="tp-warn" role="status">{note[model]}</p> : null}
                </div>
              );
            })}
          </div>
          <div className="tp-actions">
            <button type="button" className="btn-outline" onClick={download}>تنزيل النتائج</button>
            <button type="button" className="btn-outline" disabled={Boolean(running)} onClick={forget}>مسح النتائج</button>
          </div>
        </section>

        <Results results={results} library={library} />

        <section className="tp-panel" aria-labelledby="tp-tracks">
          <h2 id="tp-tracks">المقاطع</h2>
          <ol className="tp-tracks">
            {tracks.map((t) => (
              <li key={t.id} className="tp-track">
                <div className="tp-track-head">
                  <div>
                    <Link href={`/track?id=${t.id}`} prefetch={false}>{t.title || `مقطع ${t.id}`}</Link>
                    <span className="tp-muted">{t.reciter}{t.seconds ? ` · ${clock(t.seconds)}` : ''}</span>
                  </div>
                  {t.lyrics ? <span className="tp-badge">كلماته مكتوبة</span> : null}
                </div>
                <div className="tp-track-models">
                  {models.map((model) => {
                    const heard = kept[model]?.[t.id];
                    const failure = failures[`${model}:${t.id}`];
                    const now = running?.model === model && running.id === t.id;
                    const found = heard ? trackFound(t, heard.lines) : null;
                    return (
                      <div key={model} className="tp-track-model">
                        <span className="tp-model-name">{nameOf(model)}</span>
                        {now ? (
                          <span className="tp-muted"><LoaderCircle size={14} className="tp-spin" aria-hidden="true" /> يسمعه الآن…</span>
                        ) : heard ? (
                          <details>
                            <summary>
                              {whole.format(heard.lines.length)} سطراً
                              {found != null ? ` · ${pct(found)} من القصيدة المكتوبة` : ''}
                            </summary>
                            <ol className="tp-lines" dir="rtl">{heard.lines.map((line, i) => <li key={i}>{line}</li>)}</ol>
                          </details>
                        ) : failure ? (
                          <span className="tp-warn" title={failure.why}>{SAID[failure.error]}</span>
                        ) : (
                          <span className="tp-muted">لم يُسمع بعد</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </li>
            ))}
          </ol>
        </section>
      </>
    );
  }

  return (
    <MePage>
      <header className="info-hero">
        <span className="info-hero-ornament" aria-hidden="true" />
        <h1 className="info-title">تجربة البحث بسطر من القصيدة</h1>
        <p className="info-lead">
          يسمع Gemini كل مقطع ويكتب أبياته الفريدة مرة واحدة، بلا تشكيل ولا توقيت، للبحث فقط. لا يظهر هذا النص لأحد، ولا يُحفظ في قاعدة البيانات:
          النتائج تبقى في هذا المتصفح، ويمكنك تنزيلها.
        </p>
      </header>
      {body}
    </MePage>
  );
}

type Measured = ReturnType<typeof measureModel>;

/** The numbers, one column a model */
function Results({ results, library }: { results: { model: string; m: Measured }[]; library: Library }) {
  if (!results.some(({ m }) => m.tracks)) return null;
  const rows: [string, (m: Measured) => string][] = [
    ['المقاطع المسموعة', (m) => whole.format(m.tracks)],
    ['أسطر القصائد المكتوبة المجرّبة', (m) => whole.format(m.whole.queries)],
    ['وُجد مقطعها عند كتابة السطر كاملاً', (m) => pct(m.whole.found)],
    [`وُجد مقطعها عند كتابة ${whole.format(SHORT_QUERY_WORDS)} كلمات منه`, (m) => pct(m.short.found)],
    ['جاء المقطع الصحيح أولاً (سطر كامل)', (m) => pct(m.whole.first)],
    ['مقاطع أخرى طابقت السطر خطأً (من كل ١٠٠)', (m) => (m.whole.wrongShare == null ? '—' : num.format(m.whole.wrongShare * 100))],
    [`… وعند كتابة ${whole.format(SHORT_QUERY_WORDS)} كلمات`, (m) => (m.short.wrongShare == null ? '—' : num.format(m.short.wrongShare * 100))],
    ['أسطر سمعها وليست في القصيدة المكتوبة', (m) => (m.heard.inPoem == null ? '—' : pct(1 - m.heard.inPoem))],
    ['أسطره التي سمعها النموذج الآخر أيضاً', (m) => pct(m.agree.share)],
    ['أسطر فريدة لكل دقيقة صوت', (m) => (m.lines.perMinute == null ? '—' : num.format(m.lines.perMinute))],
    ['حجم النص لكل دقيقة صوت', (m) => (m.size.perMinute == null ? '—' : `${whole.format(m.size.perMinute)} بايت`)],
    [`نصوص المكتبة كلها (${whole.format(library.tracks)} مقطعاً)`, (m) => mb(m.size.libraryText)],
    ['الفهرس (تقدير)', (m) => (m.size.libraryIndex ? `${mb(m.size.libraryIndex[0])} – ${mb(m.size.libraryIndex[1])}` : '—')],
    ['متوسط وقت Gemini لكل مقطع', (m) => (m.secondsPerTrack == null ? '—' : `${whole.format(m.secondsPerTrack)} ثانية`)],
    ['وحدات الصوت لكل دقيقة (tokens)', (m) => (m.tokens.promptPerMinute == null ? '—' : whole.format(m.tokens.promptPerMinute))],
    ['وحدات الجواب لكل مقطع (tokens)', (m) => (m.tokens.outputPerTrack == null ? '—' : whole.format(m.tokens.outputPerTrack))],
  ];
  return (
    <section className="tp-panel" aria-labelledby="tp-results">
      <h2 id="tp-results">النتيجة</h2>
      <p className="tp-muted">
        يُوحَّد النصّان قبل المقارنة (أ إ آ ← ا، ة ← ه، ى ← ي، چ ← ج، گ ← ك، بلا تشكيل ولا تطويل). يُعدّ السطر موجوداً إذا وُجد {pct(FOUND_AT)} من مقاطعه الثلاثية
        في كلمات متجاورة، كما يبحث Postgres. المكتبة: {whole.format(library.tracks)} مقطعاً، نحو {whole.format(library.minutes / 60)} ساعة.
      </p>
      <div className="tp-table" role="table" aria-label="النتيجة">
        <div className="tp-row tp-row-head" role="row">
          <span role="columnheader" />
          {results.map(({ model }) => <span key={model} role="columnheader">{nameOf(model)}</span>)}
        </div>
        {rows.map(([label, value]) => (
          <div key={label} className="tp-row" role="row">
            <span role="rowheader">{label}</span>
            {results.map(({ model, m }) => <span key={model} role="cell">{m.tracks ? value(m) : '—'}</span>)}
          </div>
        ))}
      </div>
    </section>
  );
}
