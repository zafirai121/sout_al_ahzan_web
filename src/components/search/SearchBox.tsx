"use client";

// The search box in the top bar. Focused with nothing typed, the list under it
// (as wide as the box) shows what this browser searched for and opened
// lately, each one removable; typing shows instant categories, reciters and
// tracks (with inline Play and Like buttons + keyboard hint + View All CTA),
// and Enter opens the search results page. Tolerant of spaces, hamzas, harakat
// and Persian keyboard variants via arabic_search.ts.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Check, History, LayoutGrid, Pause, Play, Plus, Search, Shapes, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { usePlayer } from '@/context/PlayerContext';
import { usePlaylists } from '@/context/PlaylistContext';
import { entryKey, forget, HistoryEntry, loadHistory, remember, saveHistory } from '@/lib/search_history';
import { cleanSearchQuery, matchesArabic, searchPatterns, spacelessPattern, titleOrReciter } from '@/utils/arabic_search';
import { browsableCategories, CATEGORY_LIST } from '@/utils/categories';
import { useCategoriesWithTracks } from '@/utils/useCategoriesWithTracks';
import { getTrackData, readableTitle } from '@/utils/data_mapper';
import { thumb } from '@/utils/image';
import { DbAudioTrack, Track } from '@/types';
import { CATEGORY_ICONS } from '@/components/home/HomeParts';
import './search-box.css';

type Item = Extract<HistoryEntry, { kind: 'reciter' | 'track' | 'category' }> & {
  track?: Track;
};
// A line of the list: something to open, or words to search for
type Row = { entry: HistoryEntry; fromHistory: boolean; track?: Track };

const NOT_A_RECITER = 'مجهول';
const TRACK_COLS = 'id,title,reciter_name,reciter_id,file_url,image_url,category,duration,listen_count';
const CATEGORY_COLOR = new Map(CATEGORY_LIST.map(c => [c.id, c.color]));

const hrefOf = (e: HistoryEntry) =>
  e.kind === 'query' ? `/search?q=${encodeURIComponent(e.text)}`
    : e.kind === 'reciter' ? `/reciter?id=${e.id}`
    : e.kind === 'track' ? `/track?id=${e.id}`
    : `/category/${e.id}`;

// The categories (of those offered) whose name matches what was typed
const categoriesFor = (text: string, offered: typeof CATEGORY_LIST): Item[] => {
  if (!text) return [];
  return offered.filter(c => matchesArabic(c.title, text))
    .slice(0, 2)
    .map(c => ({ kind: 'category', id: c.id, name: c.title, sub: 'قسم' }));
};

async function suggestionsFor(text: string): Promise<Item[]> {
  const words = searchPatterns(text);
  if (words.length === 0) return [];

  let tracksQ = supabase.from('audio_library').select(TRACK_COLS);
  for (const w of words) tracksQ = tracksQ.or(titleOrReciter(w));
  let recitersQ = supabase.from('reciters').select('id,name,image_url').neq('name', NOT_A_RECITER);
  for (const w of words) recitersQ = recitersQ.filter('name', 'imatch', w);

  let [t, r] = await Promise.all([
    tracksQ.order('listen_count', { ascending: false, nullsFirst: false }).limit(5),
    recitersQ.limit(3),
  ]);

  // Automatic space-agnostic fallback when missing/extra spaces caused 0 matches
  const fallback = spacelessPattern(text);
  if (fallback && (!(t.data?.length) || !(r.data?.length))) {
    const [tf, rf] = await Promise.all([
      t.data?.length
        ? Promise.resolve(t)
        : supabase.from('audio_library').select(TRACK_COLS)
            .or(titleOrReciter(fallback))
            .order('listen_count', { ascending: false, nullsFirst: false })
            .limit(5),
      r.data?.length
        ? Promise.resolve(r)
        : supabase.from('reciters').select('id,name,image_url')
            .neq('name', NOT_A_RECITER)
            .filter('name', 'imatch', fallback)
            .limit(3),
    ]);
    t = tf;
    r = rf;
  }

  return [
    ...(r.data ?? []).map(x => ({
      kind: 'reciter' as const,
      id: String(x.id),
      name: x.name,
      sub: 'رادود',
      image: x.image_url || '',
    })),
    ...(t.data ?? []).map(row => {
      const mapped = getTrackData(row as DbAudioTrack);
      return {
        kind: 'track' as const,
        id: String(row.id),
        name: readableTitle(row.title || ''),
        sub: row.reciter_name || 'مقطع',
        image: row.image_url || '',
        track: mapped,
      };
    }),
  ];
}

export default function SearchBox() {
  const router = useRouter();
  const pathname = usePathname();
  const { currentTrack, isPlaying, playTrack, togglePlayPause } = usePlayer();
  const { isLiked, toggleLike } = usePlaylists();

  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [found, setFound] = useState<{ text: string; items: Item[] } | null>(null);
  const [active, setActive] = useState(-1);
  // A category with no tracks is not offered (all of them until that is known)
  const hasTracks = useCategoriesWithTracks();
  const offered = useMemo(() => browsableCategories(CATEGORY_LIST, hasTracks), [hasTracks]);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Prevent stray focus events right after Enter/Escape from reopening the dropdown
  const suppressFocusUntil = useRef(0);
  // Collapse repeated/trailing spaces and strip invisible chars so hitting Space never blanks results
  const typed = cleanSearchQuery(query);

  // Closed by a click anywhere else
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);

  // Ctrl+K, or "/" outside a text box, goes to the search box (deferred 0ms so "/" is never typed into the input)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"]');
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !inField)) {
        e.preventDefault();
        e.stopPropagation();
        window.setTimeout(() => {
          suppressFocusUntil.current = 0;
          input.current?.focus();
          setHistory(loadHistory());
          setOpen(true);
        }, 0);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  // What matches, a moment after typing stops
  useEffect(() => {
    if (typed.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      suggestionsFor(typed)
        .then(items => { if (live) setFound({ text: typed, items }); })
        .catch(() => { if (live) setFound({ text: typed, items: [] }); });
    }, 220);
    return () => { live = false; clearTimeout(timer); };
  }, [typed]);

  const rows: Row[] = useMemo(() => {
    if (!typed) return history.map(entry => ({ entry, fromHistory: true }));
    const items = [...categoriesFor(typed, offered), ...(found?.text === typed ? found.items : [])];
    return [
      { entry: { kind: 'query', text: typed }, fromHistory: false },
      ...items.map(({ track, ...entry }) => ({ entry, fromHistory: false, track })),
    ];
  }, [typed, history, found, offered]);
  const waiting = typed.length >= 2 && found?.text !== typed;

  const keep = (next: HistoryEntry[]) => {
    setHistory(next);
    saveHistory(next);
  };

  const go = (entry: HistoryEntry) => {
    keep(remember(loadHistory(), entry));
    suppressFocusUntil.current = Date.now() + 1200;
    setOpen(false);
    setActive(-1);
    input.current?.blur();
    // The words searched stay in the box, over their results
    setQuery(entry.kind === 'query' ? entry.text : '');
    router.push(hrefOf(entry));
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      suppressFocusUntil.current = Date.now() + 250;
      setOpen(false);
      setActive(-1);
      input.current?.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (rows.length === 0) return;
      // -1 is the box itself: past the last line, back to what was typed
      const next = active + (e.key === 'ArrowDown' ? 1 : -1);
      setActive(next < -1 ? rows.length - 1 : next >= rows.length ? -1 : next);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && active >= 0 && rows[active]) go(rows[active].entry);
      else if (typed) go({ kind: 'query', text: typed });
    }
  };

  const openPanel = () => {
    setHistory(loadHistory());
    setOpen(true);
  };

  const browsing = pathname === '/search' && !typed;

  return (
    <div className={`sb${open ? ' is-open' : ''}`} ref={box} role="search">
      <div className="sb-bar">
        <button type="button" className="sb-icon" onClick={() => (typed ? go({ kind: 'query', text: typed }) : input.current?.focus())} aria-label="ابحث" tabIndex={-1}>
          <Search size={22} />
        </button>
        <input
          ref={input}
          type="text"
          value={query}
          placeholder="ابحث عن قصيدة أو رادود أو قسم"
          onChange={e => { setQuery(e.target.value); setOpen(true); setActive(-1); }}
          onClick={openPanel}
          onFocus={() => {
            if (Date.now() < suppressFocusUntil.current) return;
            openPanel();
          }}
          onBlur={e => {
            if (!box.current?.contains(e.relatedTarget as Node | null)) {
              setOpen(false);
            }
          }}
          onKeyDown={onKey}
          aria-label="ابحث عن قصيدة أو رادود أو قسم"
          role="combobox"
          aria-expanded={open}
          aria-controls="sb-list"
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `sb-row-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        {query ? (
          <button type="button" className="sb-icon sb-clear" onClick={() => { setQuery(''); setActive(-1); input.current?.focus(); }} aria-label="امسح ما كُتب">
            <X size={20} />
          </button>
        ) : (
          <kbd className="sb-kbd" aria-hidden="true">Ctrl K</kbd>
        )}
        <span className="sb-divider" aria-hidden="true" />
        <Link href="/search" prefetch={false} className={`sb-icon sb-browse${browsing ? ' is-on' : ''}`} aria-label="تصفّح الأقسام" title="تصفّح الأقسام" onClick={() => setOpen(false)}>
          <LayoutGrid size={21} />
        </Link>
      </div>

      {open ? (
        <div className="sb-panel" id="sb-list" role="listbox" aria-label={typed ? 'اقتراحات البحث' : 'عمليات البحث الأخيرة'}>
          {typed ? (
            <div className="sb-hint" aria-hidden="true">
              <span><kbd>↑</kbd><kbd>↓</kbd> للتنقل</span>
              <span>·</span>
              <span><kbd>Enter</kbd> للبحث</span>
            </div>
          ) : null}

          {!typed && rows.length > 0 ? <p className="sb-head">عمليات البحث الأخيرة</p> : null}

          {rows.map(({ entry, fromHistory, track }, i) => {
            const isTrack = entry.kind === 'track' && !!track?.audioUrl;
            const playingThis = isTrack && isPlaying && currentTrack?.id == track.id;
            const likedThis = isTrack && isLiked(track.id);
            return (
              <div
                key={entryKey(entry)}
                id={`sb-row-${i}`}
                role="option"
                aria-selected={i === active}
                className={`sb-row${i === active ? ' is-active' : ''}${playingThis ? ' is-playing' : ''}`}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(entry)}
              >
                <div className="sb-art-wrap">
                  <Art entry={entry} fromHistory={fromHistory} />
                  {isTrack ? (
                    <button
                      type="button"
                      className="sb-art-play"
                      aria-label={playingThis ? `إيقاف ${entry.name}` : `تشغيل ${entry.name}`}
                      onClick={e => {
                        e.stopPropagation();
                        keep(remember(loadHistory(), entry));
                        if (playingThis) togglePlayPause();
                        else playTrack(track);
                      }}
                    >
                      {playingThis ? <Pause size={16} fill="currentColor" strokeWidth={0} /> : <Play size={16} fill="currentColor" strokeWidth={0} />}
                    </button>
                  ) : null}
                </div>
                <span className="sb-text">
                  <span className="sb-name">{entry.kind === 'query' ? (fromHistory ? entry.text : `ابحث عن «${entry.text}»`) : entry.name}</span>
                  {entry.kind !== 'query' && entry.sub ? <span className="sb-sub">{entry.sub}</span> : null}
                </span>
                {fromHistory ? (
                  <button
                    type="button"
                    className="sb-remove"
                    aria-label={`احذف «${entry.kind === 'query' ? entry.text : entry.name}» من السجل`}
                    onClick={e => { e.stopPropagation(); keep(forget(history, entryKey(entry))); setActive(-1); }}
                  >
                    <X size={16} />
                  </button>
                ) : isTrack ? (
                  <button
                    type="button"
                    className={`sb-quick-like${likedThis ? ' is-liked' : ''}`}
                    aria-label={likedThis ? `إزالة ${entry.name} من المفضلة` : `إضافة ${entry.name} إلى المفضلة`}
                    title={likedThis ? 'في المفضلة' : 'إضافة إلى المفضلة'}
                    onClick={e => {
                      e.stopPropagation();
                      toggleLike(track);
                    }}
                  >
                    {likedThis ? <Check size={15} strokeWidth={2.75} /> : <Plus size={15} strokeWidth={2.5} />}
                  </button>
                ) : null}
              </div>
            );
          })}

          {waiting ? <p className="sb-note" role="status">جارٍ البحث…</p> : null}
          {typed.length >= 2 && !waiting && rows.length === 1 ? <p className="sb-note">لا اقتراحات فورية، اضغط Enter لعرض كل النتائج.</p> : null}

          {typed && rows.length > 1 ? (
            <button
              type="button"
              className="sb-all-cta"
              onMouseDown={e => e.preventDefault()}
              onClick={() => go({ kind: 'query', text: typed })}
            >
              عرض كل نتائج البحث عن «{typed}»
            </button>
          ) : null}

          {!typed && rows.length > 0 ? (
            <button type="button" className="sb-forget" onMouseDown={e => e.preventDefault()} onClick={() => keep([])}>
              مسح سجل البحث
            </button>
          ) : null}

          {/* Nothing searched yet: the categories, to start from */}
          {!typed && rows.length === 0 ? (
            <div className="sb-start">
              <p className="sb-head">تصفّح الأقسام</p>
              <div className="sb-chips">
                {offered.map(c => {
                  const Icon = CATEGORY_ICONS[c.id] ?? Shapes;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className="sb-chip"
                      style={{ '--tile': c.color } as React.CSSProperties}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => go({ kind: 'category', id: c.id, name: c.title, sub: 'قسم' })}
                    >
                      <Icon size={15} />{c.title}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Each line's picture: the reciter round, the track square, the category in its colour, words as an icon. */
function Art({ entry, fromHistory }: { entry: HistoryEntry; fromHistory: boolean }) {
  if (entry.kind === 'query') {
    return <span className="sb-art sb-art--icon">{fromHistory ? <History size={18} /> : <Search size={18} />}</span>;
  }
  if (entry.kind === 'category') {
    const Icon = CATEGORY_ICONS[entry.id] ?? Shapes;
    return <span className="sb-art sb-art--category" style={{ '--tile': CATEGORY_COLOR.get(entry.id) } as React.CSSProperties}><Icon size={18} /></span>;
  }
  return (
    <span className={`sb-art sb-art--${entry.kind}`}>
      <img src={thumb(entry.image, 96)} alt="" width={44} height={44} loading="lazy" decoding="async" />
    </span>
  );
}
