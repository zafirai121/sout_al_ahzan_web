"use client";

// Search: what the top bar's box asked for — with a Spotify-style Top Result
// hero banner tinted by cover palette, matching categories, reciters, and
// tracks sorted by listen count. Tolerant of spaces, hamzas, harakat and
// Persian keyboard variants (with automatic space-agnostic fallback). With
// nothing asked, the page is for browsing: the categories and every reciter.

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Check, Pause, Play, Plus, Shapes } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { usePlayer } from '@/context/PlayerContext';
import { usePlaylists } from '@/context/PlaylistContext';
import { matchesArabic, searchPatterns, spacelessPattern, titleOrReciter } from '@/utils/arabic_search';
import { CATEGORY_LIST, categoryCode } from '@/utils/categories';
import { getTrackData } from '@/utils/data_mapper';
import { thumb } from '@/utils/image';
import { paletteStyle, usePalette } from '@/utils/palette';
import { countOf, TRACKS } from '@/utils/plural';
import { CATEGORY_ICONS, CategoryTiles, ReciterCard } from '@/components/home/HomeParts';
import TrackRows from '@/components/TrackRows';
import { DbAudioTrack, DbReciter, Track } from '@/types';
import '@/components/home/home.css';
import '@/components/search/search.css';

const COLUMNS = 'id,title,reciter_name,reciter_id,file_url,image_url,category,album,duration,listen_count';
const PAGE = 50;
const CATEGORY_TITLE = new Map(CATEGORY_LIST.map(c => [c.id, c.title]));
// A name some uploads were filed under, not a reciter
const NOT_A_RECITER = 'مجهول';

type Tab = 'all' | 'tracks' | 'reciters';
type Found =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; tracks: DbAudioTrack[]; total: number; reciters: DbReciter[]; usedFallback: boolean };

// Every word must be in the title or the reciter's name, whichever way it is spelt
function trackQuery(patterns: string[], from: number) {
  let q = supabase.from('audio_library').select(COLUMNS, { count: 'exact' });
  for (const w of patterns) q = q.or(titleOrReciter(w));
  return q.order('listen_count', { ascending: false, nullsFirst: false }).order('id', { ascending: false }).range(from, from + PAGE - 1);
}

const SEARCHING: Found = { status: 'loading' };
const NO_ROWS: DbAudioTrack[] = [];

type TopHero =
  | { kind: 'reciter'; reciter: DbReciter; tracks: Track[]; total: number }
  | { kind: 'track'; track: Track; queue: Track[] };

function TopResultBanner({ hero }: { hero: TopHero }) {
  const { currentTrack, isPlaying, playQueue, togglePlayPause } = usePlayer();
  const { isLiked, toggleLike } = usePlaylists();

  const cover = hero.kind === 'reciter'
    ? (hero.reciter.image_url || hero.tracks[0]?.imageUrl || null)
    : (hero.track.imageUrl || null);
  const palette = usePalette(cover);

  if (hero.kind === 'reciter') {
    const playingHere = isPlaying && hero.tracks.some(t => t.id == currentTrack?.id);
    return (
      <section className="search-top-section" aria-label="أفضل نتيجة">
        <p className="search-top-kicker">أفضل نتيجة</p>
        <div className="search-top-banner" style={paletteStyle(palette)}>
          <Link href={`/reciter?id=${hero.reciter.id}`} prefetch={false} className="search-top-main">
            <img
              src={thumb(hero.reciter.image_url, 240)}
              alt=""
              width={76}
              height={76}
              className="search-top-art is-round"
            />
            <div className="search-top-text">
              <span className="search-top-title">{hero.reciter.name}</span>
              <span className="search-top-sub">
                <span className="search-type-pill">رادود</span>
                {hero.total > 0 ? <span>• {countOf(hero.total, TRACKS)}</span> : null}
              </span>
            </div>
          </Link>
          <div className="search-top-actions">
            {hero.tracks.length > 0 ? (
              <button
                type="button"
                className="search-top-play"
                aria-label={playingHere ? `إيقاف ${hero.reciter.name}` : `تشغيل مقاطع ${hero.reciter.name}`}
                onClick={() => (playingHere ? togglePlayPause() : playQueue(hero.tracks, 0))}
              >
                {playingHere ? <Pause size={22} fill="currentColor" strokeWidth={0} /> : <Play size={22} fill="currentColor" strokeWidth={0} />}
              </button>
            ) : null}
            <Link href={`/reciter?id=${hero.reciter.id}`} prefetch={false} className="search-top-link">
              صفحة الرادود
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const playingThis = isPlaying && currentTrack?.id == hero.track.id;
  const liked = isLiked(hero.track.id);
  return (
    <section className="search-top-section" aria-label="أفضل نتيجة">
      <p className="search-top-kicker">أفضل نتيجة</p>
      <div className="search-top-banner" style={paletteStyle(palette)}>
        <Link href={`/track?id=${hero.track.id}`} prefetch={false} className="search-top-main">
          <img
            src={thumb(hero.track.imageUrl, 240)}
            alt=""
            width={76}
            height={76}
            className="search-top-art"
          />
          <div className="search-top-text">
            <span className="search-top-title">{hero.track.title}</span>
            <span className="search-top-sub">
              <span className="search-type-pill">قصيدة</span>
              <span>• {hero.track.artist}</span>
            </span>
          </div>
        </Link>
        <div className="search-top-actions">
          {hero.track.audioUrl ? (
            <button
              type="button"
              className="search-top-play"
              aria-label={playingThis ? `إيقاف ${hero.track.title}` : `تشغيل ${hero.track.title}`}
              onClick={() => (playingThis ? togglePlayPause() : playQueue(hero.queue, 0))}
            >
              {playingThis ? <Pause size={22} fill="currentColor" strokeWidth={0} /> : <Play size={22} fill="currentColor" strokeWidth={0} />}
            </button>
          ) : null}
          <button
            type="button"
            className={`search-top-like${liked ? ' is-liked' : ''}`}
            aria-label={liked ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
            title={liked ? 'في المفضلة' : 'إضافة إلى المفضلة'}
            onClick={() => toggleLike(hero.track)}
          >
            {liked ? <Check size={18} strokeWidth={2.75} /> : <Plus size={18} strokeWidth={2.5} />}
          </button>
        </div>
      </div>
    </section>
  );
}

function Results({ query }: { query: string }) {
  const { playQueue } = usePlayer();
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState(false);
  const words = useMemo(() => searchPatterns(query), [query]);
  const fallback = useMemo(() => spacelessPattern(query), [query]);
  // What was found, and the tab chosen, for the search (and try) they belong
  // to: another search is loading, on "all", until its own results come
  const asked = `${query}\u0001${attempt}`;
  const [result, setResult] = useState<{ asked: string; found: Found } | null>(null);
  const found: Found = result?.asked === asked ? result.found : SEARCHING;
  const [chosen, setChosen] = useState<{ asked: string; tab: Tab } | null>(null);
  const tab: Tab = chosen?.asked === asked ? chosen.tab : 'all';
  const setTab = (next: Tab) => setChosen({ asked, tab: next });

  useEffect(() => {
    let live = true;
    const setFound = (next: Found) => setResult({ asked, found: next });
    let recitersQ = supabase.from('reciters').select('id,name,image_url').neq('name', NOT_A_RECITER);
    for (const w of words) recitersQ = recitersQ.filter('name', 'imatch', w);

    Promise.all([trackQuery(words, 0), recitersQ.order('name').limit(24)])
      .then(async ([t, r]) => {
        if (t.error) throw t.error;
        let finalT = t;
        let finalR = r;
        let usedFallback = false;

        // If spaces/joined words prevented matching, automatically retry space-agnostically
        if (fallback && (!(t.data?.length) || !(r.data?.length))) {
          const [tf, rf] = await Promise.all([
            t.data?.length ? Promise.resolve(t) : trackQuery([fallback], 0),
            r.data?.length
              ? Promise.resolve(r)
              : supabase.from('reciters').select('id,name,image_url')
                  .neq('name', NOT_A_RECITER)
                  .filter('name', 'imatch', fallback)
                  .order('name')
                  .limit(24),
          ]);
          if (!tf.error && !t.data?.length && tf.data?.length) {
            finalT = tf;
            usedFallback = true;
          }
          if (!rf.error && !r.data?.length && rf.data?.length) {
            finalR = rf;
          }
        }

        if (live) {
          setFound({
            status: 'ready',
            tracks: (finalT.data ?? []) as DbAudioTrack[],
            total: finalT.count ?? 0,
            reciters: (finalR.data ?? []) as DbReciter[],
            usedFallback,
          });
        }
      })
      .catch(e => {
        console.error('Search failed:', e);
        if (live) setFound({ status: 'failed' });
      });
    return () => { live = false; };
  }, [words, fallback, attempt, asked]);

  const tracks = found.status === 'ready' ? found.tracks : NO_ROWS;
  const list = useMemo(() => tracks.map(row => ({ row, track: getTrackData(row) })), [tracks]);
  const queue = useMemo(() => list.map(e => e.track).filter(t => t.audioUrl), [list]);
  const matchingCategories = useMemo(
    () => CATEGORY_LIST.filter(c => matchesArabic(c.title, query)),
    [query],
  );

  const loadMore = async () => {
    if (found.status !== 'ready' || more) return;
    setMore(true);
    const activePatterns = found.usedFallback && fallback ? [fallback] : words;
    const { data } = await trackQuery(activePatterns, found.tracks.length);
    setMore(false);
    if (!data) return;
    // Onto the results they were read for (not a search made meanwhile)
    setResult(r => (r && r.asked === asked && r.found.status === 'ready'
      ? { asked, found: { ...r.found, tracks: [...r.found.tracks, ...(data as DbAudioTrack[])] } }
      : r));
  };

  if (found.status === 'loading') {
    return (
      <div className="search-skeleton" aria-busy="true">
        <p className="sr-only" role="status">جارٍ البحث عن «{query}»</p>
        {Array.from({ length: 8 }, (_, i) => <span key={i} aria-hidden="true" />)}
      </div>
    );
  }

  if (found.status === 'failed') {
    return (
      <div className="search-empty">
        <span className="empty-ornament-band" aria-hidden="true" />
        <span className="empty-ornament" aria-hidden="true" />
        <p>تعذّر البحث. تحقّق من اتصالك بالإنترنت ثم أعد المحاولة.</p>
        <button type="button" className="btn-gold" onClick={() => setAttempt(a => a + 1)}>إعادة المحاولة</button>
      </div>
    );
  }

  const { total, reciters } = found;
  if (total === 0 && reciters.length === 0 && matchingCategories.length === 0) {
    return (
      <>
        <div className="search-empty">
          <span className="empty-ornament-band" aria-hidden="true" />
          <span className="empty-ornament" aria-hidden="true" />
          <p>لا نتائج لـ «{query}».</p>
          <p className="search-empty-hint">جرّب كلمة واحدة من العنوان، أو اسم الرادود وحده.</p>
        </div>
        <CategoryTiles />
      </>
    );
  }

  // Decide the strongest "Top Result" hero (Reciter when query matches a reciter name, else Top Track)
  let topHero: TopHero | null = null;
  if (reciters.length > 0 && (matchesArabic(reciters[0].name, query) || queue.length === 0)) {
    const reciterTracks = queue.filter(t => String(t.reciterId) === String(reciters[0].id));
    topHero = {
      kind: 'reciter',
      reciter: reciters[0],
      tracks: reciterTracks.length > 0 ? reciterTracks : queue,
      total: reciterTracks.length > 0 ? total : queue.length,
    };
  } else if (queue.length > 0) {
    topHero = { kind: 'track', track: queue[0], queue };
  }

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'all', label: 'الكل', count: total + reciters.length },
    { id: 'tracks', label: 'المقاطع', count: total },
    { id: 'reciters', label: 'الرواديد', count: reciters.length },
  ];
  const showReciters = reciters.length > 0 && tab !== 'tracks';
  const showTracks = total > 0 && tab !== 'reciters';

  return (
    <>
      {tabs.some(t => t.count > 0) ? (
        <div className="search-tabs" role="group" aria-label="نوع النتائج">
          {tabs.filter(t => t.count > 0).map(t => (
            <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label} <span>{t.count}</span>
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'all' && topHero ? <TopResultBanner hero={topHero} /> : null}

      {tab === 'all' && matchingCategories.length > 0 ? (
        <div className="search-cat-chips" aria-label="الأقسام المطابقة">
          {matchingCategories.map(c => {
            const Icon = CATEGORY_ICONS[c.id] ?? Shapes;
            return (
              <Link key={c.id} href={`/category/${c.id}`} prefetch={false} className="search-cat-chip" style={{ '--tile': c.color } as React.CSSProperties}>
                <Icon size={16} />
                <span>قسم {c.title}</span>
              </Link>
            );
          })}
        </div>
      ) : null}

      {showReciters ? (
        <section className="search-section" aria-labelledby="search-reciters">
          <header className="home-shelf-header">
            <h2 id="search-reciters">الرواديد</h2>
            {tab === 'all' && reciters.length > 6 ? (
              <button type="button" className="home-show-all" onClick={() => setTab('reciters')}>عرض الكل</button>
            ) : null}
          </header>
          <div className="search-reciters">
            {(tab === 'all' ? reciters.slice(0, 6) : reciters).map(r => <ReciterCard key={r.id} item={r} />)}
          </div>
        </section>
      ) : null}

      {showTracks ? (
        <section className="search-section" aria-labelledby="search-tracks">
          <header className="home-shelf-header">
            <div>
              <h2 id="search-tracks">المقاطع</h2>
              <p className="home-shelf-subtitle">{countOf(total, TRACKS)}، الأكثر استماعاً أولاً</p>
            </div>
            {queue.length > 0 ? (
              <button type="button" className="btn-gold" onClick={() => playQueue(queue, 0)}>
                <Play size={18} fill="currentColor" strokeWidth={0} />
                تشغيل النتائج
              </button>
            ) : null}
          </header>
          <TrackRows
            queue={queue}
            asideTitle="القسم"
            rows={list.map(({ row, track }) => ({
              track,
              sub: row.reciter_id
                ? <Link href={`/reciter?id=${row.reciter_id}`} prefetch={false}>{track.artist}</Link>
                : track.artist,
              aside: CATEGORY_TITLE.get(categoryCode(row.category)) ?? '',
            }))}
          />
          {tracks.length < total ? (
            <div className="search-more">
              <button type="button" className="btn-outline" onClick={loadMore} disabled={more}>
                {more ? 'جارٍ التحميل…' : 'عرض المزيد'}
              </button>
              <span>بقي {countOf(total - tracks.length, TRACKS)}</span>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/** With nothing asked: the categories, and every reciter by name. */
function Browse() {
  const [reciters, setReciters] = useState<DbReciter[] | null>(null);
  useEffect(() => {
    supabase.from('reciters').select('id,name,image_url').neq('name', NOT_A_RECITER).order('name')
      .then(({ data }) => setReciters((data ?? []) as DbReciter[]));
  }, []);

  return (
    <>
      <CategoryTiles />
      <section className="search-section" aria-labelledby="search-all-reciters">
        <header className="home-shelf-header">
          <h2 id="search-all-reciters">كل الرواديد</h2>
        </header>
        {reciters === null ? (
          <div className="search-skeleton search-skeleton--grid" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => <span key={i} />)}
          </div>
        ) : (
          <div className="search-reciters">
            {reciters.map(r => <ReciterCard key={r.id} item={r} />)}
          </div>
        )}
      </section>
    </>
  );
}

function SearchContent() {
  const query = (useSearchParams().get('q') ?? '').trim();

  return (
    <div className="content-inner search-page">
      <header className="search-head">
        <h1>{query ? <>نتائج البحث عن «{query}»</> : 'ابحث وتصفّح'}</h1>
        {query ? null : <p>اكتب اسم قصيدة أو رادود في مربع البحث أعلى الصفحة، أو تصفّح الأقسام والرواديد.</p>}
      </header>
      {query && (searchPatterns(query).length > 0 || spacelessPattern(query)) ? <Results key={query} query={query} /> : <Browse />}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<div className="content-inner search-page" />}>
      <SearchContent />
    </Suspense>
  );
}
