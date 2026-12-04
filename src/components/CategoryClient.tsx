"use client";

import React, { useEffect, useMemo, useRef, useState, use } from 'react';
import Link from 'next/link';
import { usePlayer } from '@/context/PlayerContext';
import { supabase } from '@/lib/supabase';
import { getTrackData } from '@/utils/data_mapper';
import { thumb } from '@/utils/image';
import { paletteStyle, usePalette } from '@/utils/palette';
import TrackRows from './TrackRows';
import { Shelf, TrackCard } from '@/components/home/HomeParts';
import { countOf, TRACKS } from '@/utils/plural';
import { ChevronLeft, ChevronRight, Link2, ListEnd, Pause, Play, Shuffle, UserRound } from 'lucide-react';
import { DbAudioTrack, DbReciter } from '@/types';
import '@/components/home/home.css';
import './category.css';

const COLUMNS = 'id,title,reciter_name,reciter_id,file_url,image_url,category,duration,listen_count';
const PAGE = 50;
const NOT_A_RECITER = 'مجهول';

const CATEGORY_MAP: Record<string, { title: string; dbCategories: string[]; color: string }> = {
  'hussainiya_poems': { title: 'قصائد حسينية', dbCategories: ['hussainiya_poems', 'قصائد حسينية', 'لطميات وقصائد', 'لطمية', 'latmiya', 'nazla', 'shoor', 'شور'], color: '#7A1F2B' },
  'muwalid': { title: 'مواليد', dbCategories: ['muwalid', 'مواليد'], color: '#1F6B4F' },
  'naei': { title: 'نعي', dbCategories: ['naei', 'نعي'], color: '#5B2A4E' },
  'dua': { title: 'أدعية ومناجاة', dbCategories: ['dua', 'أدعية ومناجاة', 'adhkar'], color: '#1D5560' },
  'quran': { title: 'القرآن الكريم', dbCategories: ['quran', 'قرآن'], color: '#2D5B3F' },
  'ziyarat': { title: 'زيارات', dbCategories: ['ziyarat', 'زيارات'], color: '#8A5A16' },
  'lectures': { title: 'محاضرات', dbCategories: ['lectures', 'محاضرات'], color: '#2E3A6B' },
  'variety': { title: 'منوعات', dbCategories: ['variety', 'منوعات'], color: '#3D4A57' },
  'nasheed': { title: 'أناشيد إسلامية', dbCategories: ['أناشيد', 'nasheed', 'anasheed'], color: '#8A4B26' },
  // The homepage's «مواليد وأفراح»: the births and the nasheeds together
  'afrah': { title: 'مواليد وأفراح', dbCategories: ['muwalid', 'مواليد', 'أناشيد', 'nasheed', 'anasheed'], color: '#1F6B4F' },
};

/** The list in a new order, every order as likely */
function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export default function CategoryClient({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const id = resolvedParams.id;
  const categoryInfo = CATEGORY_MAP[id] || { title: 'تصنيف غير معروف', dbCategories: [id], color: '#333' };

  // Reciters who have tracks in this category, ranked by popularity inside this category
  const [reciters, setReciters] = useState<DbReciter[]>([]);
  const [recitersLoadedFor, setRecitersLoadedFor] = useState<string | null>(null);
  // Selected reciter id ('all' = show all reciters, string = specific reciter id, null = pending initial pick)
  const [selectedReciterId, setSelectedReciterId] = useState<string | 'all' | null>(null);

  const [items, setItems] = useState<DbAudioTrack[]>([]);
  const [total, setTotal] = useState(0);
  const [top, setTop] = useState<DbAudioTrack[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const recitersRailRef = useRef<HTMLDivElement>(null);
  const { playQueue, addToQueue, currentTrack, isPlaying, togglePlayPause } = usePlayer();

  // 1. Load category reciters (ranked by listens inside this category) + top tracks for bottom shelf
  useEffect(() => {
    let live = true;
    const dbCats = (CATEGORY_MAP[id]?.dbCategories) ?? [id];

    Promise.all([
      supabase.from('reciters').select('id,name,image_url').neq('name', NOT_A_RECITER),
      supabase.from('audio_library').select('reciter_id,listen_count,image_url')
        .in('category', dbCats)
        .not('reciter_id', 'is', null)
        .order('listen_count', { ascending: false, nullsFirst: false })
        .limit(1000),
      supabase.from('audio_library').select('reciter_id,image_url')
        .in('category', dbCats)
        .not('reciter_id', 'is', null)
        .order('id', { ascending: false })
        .limit(500),
      supabase.from('audio_library').select(COLUMNS)
        .in('category', dbCats)
        .order('listen_count', { ascending: false, nullsFirst: false })
        .limit(10),
    ]).then(([allReciters, popularIds, newestIds, bestTracks]) => {
      if (!live) return;

      const scores = new Map<string, number>();
      const fallbackImg = new Map<string, string>();
      const bump = (rid: unknown, weight: number, img?: unknown) => {
        if (rid === null || rid === undefined) return;
        const key = String(rid);
        scores.set(key, (scores.get(key) ?? 0) + weight);
        if (typeof img === 'string' && img && !fallbackImg.has(key)) {
          fallbackImg.set(key, img);
        }
      };
      for (const row of (popularIds.data ?? [])) {
        bump(row.reciter_id, Math.max(1, Number(row.listen_count) || 1), row.image_url);
      }
      for (const row of (newestIds.data ?? [])) {
        bump(row.reciter_id, 1, row.image_url);
      }

      const matched = ((allReciters.data ?? []) as DbReciter[])
        .filter(r => scores.has(String(r.id)))
        .map(r => (r.image_url ? r : { ...r, image_url: fallbackImg.get(String(r.id)) }))
        .sort((a, b) => (scores.get(String(b.id)) ?? 0) - (scores.get(String(a.id)) ?? 0));

      setReciters(matched);
      setTop((bestTracks.data ?? []) as DbAudioTrack[]);
      setSelectedReciterId(matched.length > 0 ? String(matched[0].id) : 'all');
      setRecitersLoadedFor(id);
    }).catch(error => {
      console.error('Error fetching category reciters:', error);
      if (live) {
        setReciters([]);
        setSelectedReciterId('all');
        setRecitersLoadedFor(id);
      }
    });

    return () => { live = false; };
  }, [id]);

  // Active filter key once reciters are resolved for the current category id
  const activeSelection = recitersLoadedFor === id ? (selectedReciterId ?? 'all') : null;
  const fetchKey = activeSelection ? `${id}:${activeSelection}` : null;
  const loading = !fetchKey || loadedKey !== fetchKey;

  const buildTrackQuery = (selection: string, from: number) => {
    const dbCats = (CATEGORY_MAP[id]?.dbCategories) ?? [id];
    let q = supabase.from('audio_library').select(COLUMNS, { count: 'exact' }).in('category', dbCats);
    if (selection !== 'all') {
      q = q.eq('reciter_id', selection);
    }
    return q
      .order('listen_count', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1);
  };

  // 2. Load tracks for the active reciter (or all reciters) in this category
  useEffect(() => {
    if (!activeSelection || !fetchKey) return;
    let live = true;
    (async () => {
      try {
        const { data, count, error } = await buildTrackQuery(activeSelection, 0);
        if (error) throw error;
        if (!live) return;
        setItems((data ?? []) as DbAudioTrack[]);
        setTotal(count ?? 0);
        setLoadedKey(fetchKey);
      } catch (error) {
        console.error('Error fetching category tracks:', error);
        if (live) setLoadedKey(fetchKey);
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchKey]);

  const loadMore = async () => {
    if (more || !activeSelection) return;
    setMore(true);
    const { data } = await buildTrackQuery(activeSelection, items.length);
    setMore(false);
    if (data) setItems(list => [...list, ...(data as DbAudioTrack[])]);
  };

  const selectedReciter = useMemo(
    () => (activeSelection && activeSelection !== 'all'
      ? reciters.find(r => String(r.id) === activeSelection) ?? null
      : null),
    [reciters, activeSelection],
  );

  // Dynamic header cover & gradient derived from the chosen reciter's photo
  const heroCoverUrl = selectedReciter?.image_url || reciters[0]?.image_url || null;
  const heroPalette = usePalette(selectedReciter?.image_url || null);

  // The tracks as the shared list shows them, and those that can be played, in order
  const tracks = useMemo(() => items.map(getTrackData), [items]);
  const queue = useMemo(() => tracks.filter(t => t.audioUrl), [tracks]);
  const topTracks = useMemo(() => top.map(getTrackData).filter(t => t.audioUrl), [top]);
  const fromHere = queue.some(t => t.id == currentTrack?.id);
  const playingHere = fromHere && isPlaying;

  // What the buttons beside play did, said for a moment
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 2500);
    return () => clearTimeout(t);
  }, [note]);

  const playAll = () => {
    if (fromHere) togglePlayPause();
    else if (queue.length) playQueue(queue, 0);
  };
  const queueAll = () => {
    queue.forEach(addToQueue);
    setNote(`أُضيف ${countOf(queue.length, TRACKS)} إلى قائمة الانتظار`);
  };
  const copyLink = () => {
    navigator.clipboard?.writeText(window.location.href).then(() => setNote('نُسخ رابط القسم'), () => {});
  };

  const scrollReciters = (dir: -1 | 1) => {
    const el = recitersRailRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 420, behavior: 'smooth' });
  };

  const pageTitle = selectedReciter ? selectedReciter.name : categoryInfo.title;
  const heroStyle: React.CSSProperties = selectedReciter && heroPalette
    ? paletteStyle(heroPalette)
    : ({ '--hero-main': categoryInfo.color, '--hero-accent': 'rgba(20, 20, 20, 0.7)' } as React.CSSProperties);

  return (
    <div className="content-inner category-page" style={heroStyle}>
      <div className="category-hero-bg">
        {/* Top Hero: Circular reciter cover + dynamic portrait gradient */}
        <div className="track-page-header-container category-hero">
          <div className="category-hero-cover">
            {heroCoverUrl ? (
              <img
                key={heroCoverUrl}
                src={thumb(heroCoverUrl, 480)}
                alt={selectedReciter ? selectedReciter.name : categoryInfo.title}
                width={220}
                height={220}
              />
            ) : (
              <span aria-hidden="true" className="category-hero-fallback">
                {categoryInfo.title}
              </span>
            )}
          </div>
          <div className="track-page-info category-hero-info">
            <span className="track-page-type category-hero-kicker">
              {selectedReciter ? `تصنيف • ${categoryInfo.title}` : 'تصنيف'}
            </span>
            <h1 className="track-page-title-text category-hero-title">{pageTitle}</h1>
            <div className="track-page-meta category-hero-meta">
              <span className="category-hero-count">
                {loading ? 'جاري التحميل…' : countOf(total, TRACKS)}
              </span>
              {selectedReciter ? (
                <Link href={`/reciter?id=${selectedReciter.id}`} prefetch={false} className="category-reciter-link">
                  <UserRound size={15} />
                  <span>صفحة الرادود</span>
                </Link>
              ) : null}
            </div>
          </div>
        </div>

        {/* Circular Reciters Strip at the top of the page */}
        {reciters.length > 0 ? (
          <section className="category-reciters" aria-label={`رواديد ${categoryInfo.title}`}>
            <div className="category-reciters-head">
              <div className="category-reciters-title-wrap">
                <h2>الرواديد</h2>
                <span className="category-reciters-hint">اختر رادوداً لعرض مقاطعه في {categoryInfo.title}</span>
              </div>
              <div className="category-reciters-tools">
                <button
                  type="button"
                  className={`category-all-pill${activeSelection === 'all' ? ' is-active' : ''}`}
                  aria-pressed={activeSelection === 'all'}
                  onClick={() => setSelectedReciterId('all')}
                >
                  كل الرواديد
                </button>
                <button type="button" className="home-scroll" onClick={() => scrollReciters(1)} aria-label="السابق">
                  <ChevronRight size={18} />
                </button>
                <button type="button" className="home-scroll" onClick={() => scrollReciters(-1)} aria-label="التالي">
                  <ChevronLeft size={18} />
                </button>
              </div>
            </div>

            <div className="category-reciters-rail" ref={recitersRailRef} role="tablist" aria-label="اختيار الرادود">
              {reciters.map(r => {
                const rid = String(r.id);
                const active = activeSelection === rid;
                return (
                  <button
                    key={rid}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`category-reciter-chip${active ? ' is-active' : ''}`}
                    onClick={() => setSelectedReciterId(rid)}
                  >
                    <span className="category-reciter-avatar">
                      {r.image_url ? (
                        <img src={thumb(r.image_url, 240)} alt="" width={88} height={88} loading="lazy" decoding="async" />
                      ) : (
                        <UserRound size={32} />
                      )}
                    </span>
                    <span className="category-reciter-name">{r.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Play, and beside it: shuffle, everything to the queue, the page's link */}
        <div className="category-actions">
          <button type="button" className="big-play-btn" onClick={playAll} disabled={!queue.length} aria-label={playingHere ? 'إيقاف' : `تشغيل ${pageTitle}`}>
            {playingHere ? (
              <Pause size={24} color="#000" fill="currentColor" strokeWidth={0} />
            ) : (
              <Play size={24} color="#000" fill="currentColor" strokeWidth={0} />
            )}
          </button>
          <button type="button" className="category-icon-btn" onClick={() => playQueue(shuffled(queue), 0)} disabled={!queue.length} aria-label={`تشغيل ${pageTitle} عشوائياً`} title="تشغيل عشوائي">
            <Shuffle size={28} />
          </button>
          <button type="button" className="category-icon-btn" onClick={queueAll} disabled={!queue.length} aria-label="أضف كل المقاطع إلى قائمة الانتظار" title="أضف الكل إلى قائمة الانتظار">
            <ListEnd size={28} />
          </button>
          <button type="button" className="category-icon-btn" onClick={copyLink} aria-label="نسخ رابط القسم" title="نسخ رابط القسم">
            <Link2 size={28} />
          </button>
          <span className="category-note" role="status">{note}</span>
        </div>

        {loading ? (
          <div className="category-loading">جاري التحميل…</div>
        ) : items.length > 0 ? (
          <div className="category-list">
            <TrackRows
              queue={queue}
              asideTitle="الاستماعات"
              rows={tracks.map(t => ({ track: t, sub: t.artist, aside: t.plays ?? 0 }))}
            />

            {items.length < total ? (
              <div className="category-more">
                <button type="button" className="btn-outline" onClick={loadMore} disabled={more}>
                  {more ? 'جارٍ التحميل…' : 'عرض المزيد'}
                </button>
                <span>بقي {countOf(total - items.length, TRACKS)}</span>
              </div>
            ) : null}

            {topTracks.length >= 4 ? (
              <div className="category-top">
                <Shelf title={`الأكثر استماعاً في ${categoryInfo.title}`}>
                  {topTracks.map(t => <TrackCard key={t.id} item={t} queue={topTracks} />)}
                </Shelf>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="category-empty">
            لا توجد مقاطع في هذا التصنيف حالياً.
          </div>
        )}
      </div>
    </div>
  );
}
