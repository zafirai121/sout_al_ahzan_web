"use client";

// The listener's library beside every page: their likes, pinned items, folders,
// playlists, recent reciters and tracks, with Spotify-grade inline Arabic search,
// 4 sort modes, 4 view layouts (compact list, list, compact grid, grid),
// collapse/full-expand controls, pinning (up to 4 items), and context menus.

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { usePlaylists, Playlist, PlaylistFolder } from '@/context/PlaylistContext';
import { usePlayer } from '@/context/PlayerContext';
import { thumb } from '@/utils/image';
import { countOf, PLAYLISTS, TRACKS } from '@/utils/plural';
import { useRecentReciters } from '@/utils/recent_reciters';
import { useStoredText } from '@/utils/browser_value';
import { getTrackData } from '@/utils/data_mapper';
import { matchesArabic, normalizeArabic } from '@/utils/arabic_search';
import {
  AlignJustify,
  Check,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  Grid3x3,
  Heart,
  LayoutGrid,
  Library,
  Link2,
  List,
  ListMusic,
  Maximize2,
  Minimize2,
  Music,
  PanelRightOpen,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import './AuthModal.css';
import './sidebar.css';

type Filter = 'playlists' | 'reciters' | 'recent' | null;
type Sort = 'recent-played' | 'recent' | 'name' | 'creator';
type ViewMode = 'compact-list' | 'list' | 'compact-grid' | 'grid';
type SizeMode = 'normal' | 'collapsed' | 'expanded';

const SORT_KEY = 'soutalahzan_library_sort';
const VIEW_KEY = 'soutalahzan_library_view';
const MODE_KEY = 'soutalahzan_library_mode';
const PINS_KEY = 'soutalahzan_library_pins';
const MAX_PINS = 4;
const RECENT_SHOWN = 6;
const DRAG_TYPE = 'text/x-sawt-playlist';
const ALL_PLAYLISTS = '/playlists?view=all';

const SORT_LABELS: Record<Sort, string> = {
  'recent-played': 'تم الاستماع إليها مؤخراً',
  recent: 'المضافة مؤخراً',
  name: 'ترتيب أبجدي',
  creator: 'منشئ المحتوى',
};

const VIEW_OPTIONS: { id: ViewMode; label: string; icon: React.ReactNode }[] = [
  { id: 'compact-list', label: 'قائمة مضغوطة', icon: <AlignJustify size={16} /> },
  { id: 'list', label: 'قائمة', icon: <List size={16} /> },
  { id: 'compact-grid', label: 'شبكة مضغوطة', icon: <Grid3x3 size={16} /> },
  { id: 'grid', label: 'شبكة', icon: <LayoutGrid size={16} /> },
];

interface MenuItem {
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  checked?: boolean;
  divider?: boolean;
  sectionTitle?: string;
}

interface Menu {
  key: string;
  label: string;
  items: MenuItem[];
  x: number;
  y: number;
  viewPicker?: {
    current: ViewMode;
    onSelect: (v: ViewMode) => void;
  };
}

type Dialog =
  | { kind: 'new-playlist' }
  | { kind: 'new-folder'; move?: string }
  | { kind: 'rename-playlist' | 'rename-folder'; id: string; name: string }
  | { kind: 'delete-playlist'; id: string; name: string };

const NAMING = {
  'new-playlist': { title: 'إنشاء قائمة تشغيل', hint: 'اسم القائمة', action: 'إنشاء' },
  'new-folder': { title: 'إنشاء مجلد', hint: 'اسم المجلد', action: 'إنشاء' },
  'rename-playlist': { title: 'تغيير اسم القائمة', hint: 'اسم القائمة', action: 'حفظ' },
  'rename-folder': { title: 'تغيير اسم المجلد', hint: 'اسم المجلد', action: 'حفظ' },
};

const coverOf = (p: Playlist): string | null => {
  const t = p.tracks[0];
  return t ? (t.thumbnailUrl || t.thumbnail_url || t.imageUrl || t.image_url || null) : null;
};

const creatorOf = (p: Playlist): string => {
  const first = p.tracks[0];
  if (first) {
    const artist = first.artist || first.reciter_name;
    if (artist) return String(artist);
  }
  return p.from || 'مكتبتك';
};

const under = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.right, y: r.bottom + 6 };
};

function parsePins(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const raw = JSON.parse(stored);
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, MAX_PINS) : [];
  } catch {
    return [];
  }
}

function LibraryMenu({
  menu,
  returnTo,
  onClose,
}: {
  menu: Menu;
  returnTo: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setAt({
      left: Math.max(8, Math.min(menu.x - width, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)),
    });
  }, [menu]);

  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const opener = returnTo;
    return () => {
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, [returnTo]);

  useEffect(() => {
    const beside = (e: MouseEvent) => {
      const target = e.target as Element;
      if (!ref.current?.contains(target) && !target.closest?.('.sidebar [aria-haspopup="menu"]')) onClose();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const options = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
      const now = options.indexOf(document.activeElement as HTMLElement);
      options[(now + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
    };
    const gone = () => onClose();
    document.addEventListener('mousedown', beside);
    document.addEventListener('keydown', keys);
    window.addEventListener('resize', gone);
    window.addEventListener('blur', gone);
    return () => {
      document.removeEventListener('mousedown', beside);
      document.removeEventListener('keydown', keys);
      window.removeEventListener('resize', gone);
      window.removeEventListener('blur', gone);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="lib-menu" role="menu" aria-label={menu.label} style={at}>
      {menu.items.map((item, i) => (
        <React.Fragment key={i}>
          {item.divider ? <div className="lib-menu-line" role="separator" /> : null}
          {item.sectionTitle ? <div className="lib-menu-section">{item.sectionTitle}</div> : null}
          <button
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked}
            className={`lib-menu-item${item.checked !== undefined ? ' is-radio' : ''}${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`}
            onClick={() => {
              onClose();
              item.onClick();
            }}
          >
            {item.checked === undefined ? (
              <>
                <span className="lib-menu-icon">{item.icon}</span>
                <span className="lib-menu-text">
                  <span>{item.label}</span>
                  {item.hint ? <small>{item.hint}</small> : null}
                </span>
              </>
            ) : (
              <>
                <span className="lib-menu-text">
                  <span>{item.label}</span>
                  {item.hint ? <small>{item.hint}</small> : null}
                </span>
                <span className="lib-menu-check" aria-hidden="true">
                  {item.checked ? <Check size={16} /> : null}
                </span>
              </>
            )}
          </button>
        </React.Fragment>
      ))}

      {menu.viewPicker ? (
        <>
          <div className="lib-menu-line" role="separator" />
          <div className="lib-menu-section">طريقة العرض</div>
          <div className="lib-view-bar" role="group" aria-label="طريقة العرض">
            {VIEW_OPTIONS.map(opt => {
              const active = menu.viewPicker!.current === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`lib-view-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  aria-label={opt.label}
                  title={opt.label}
                  onClick={() => {
                    menu.viewPicker!.onSelect(opt.id);
                    onClose();
                  }}
                >
                  {opt.icon}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}

function LibraryDialog({
  title,
  returnTo,
  onClose,
  children,
}: {
  title: string;
  returnTo: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [onClose]);

  useLayoutEffect(() => {
    const opener = returnTo;
    return () => {
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, [returnTo]);

  return (
    <div
      className="auth-modal-overlay"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="auth-modal-container lib-dialog" role="dialog" aria-modal="true" aria-labelledby="lib-dialog-title">
        <button type="button" className="auth-modal-close" onClick={onClose} aria-label="إغلاق">
          <X size={20} />
        </button>
        <h2 id="lib-dialog-title" className="auth-modal-title">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

function NameForm({
  initial,
  hint,
  action,
  onSubmit,
  onCancel,
}: {
  initial: string;
  hint: string;
  action: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const ok = name.trim().length > 0;
  return (
    <form
      className="lib-dialog-form"
      onSubmit={e => {
        e.preventDefault();
        if (ok) onSubmit(name.trim());
      }}
    >
      <input
        className="auth-input"
        value={name}
        onChange={e => setName(e.target.value)}
        onFocus={e => e.currentTarget.select()}
        placeholder={hint}
        aria-label={hint}
        maxLength={100}
        autoFocus
      />
      <div className="lib-dialog-actions">
        <button type="submit" className="btn-gold" disabled={!ok}>
          {action}
        </button>
        <button type="button" className="btn-outline" onClick={onCancel}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

function MoreButton({ label, open, onOpen }: { label: string; open: boolean; onOpen: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="lib-more"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      title="خيارات"
      onClick={e => {
        e.stopPropagation();
        onOpen(e.currentTarget);
      }}
    >
      <Ellipsis size={18} />
    </button>
  );
}

export default function SideBar() {
  const {
    playlists,
    folders,
    likedTracks,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    createFolder,
    renameFolder,
    deleteFolder,
    movePlaylistToFolder,
  } = usePlaylists();
  const { recentTracks, playQueue } = usePlayer();
  const reciters = useRecentReciters();
  const router = useRouter();

  const [filter, setFilter] = useState<Filter>(null);
  const [storedSort, keepSort] = useStoredText(SORT_KEY);
  const sort: Sort =
    storedSort === 'name' || storedSort === 'creator' || storedSort === 'recent-played' || storedSort === 'recent'
      ? storedSort
      : 'recent';

  const [storedView, keepView] = useStoredText(VIEW_KEY);
  const view: ViewMode =
    storedView === 'compact-list' || storedView === 'list' || storedView === 'compact-grid' || storedView === 'grid'
      ? storedView
      : 'list';

  const [storedMode, keepMode] = useStoredText(MODE_KEY);
  const sizeMode: SizeMode =
    storedMode === 'collapsed' || storedMode === 'expanded' ? storedMode : 'normal';
  const [isMediumViewport, setIsMediumViewport] = useState(false);
  const [mediumExpanded, setMediumExpanded] = useState(false);

  useEffect(() => {
    const mql = window.matchMedia('(max-width: 1200px) and (min-width: 901px)');
    const sync = (matches: boolean) => {
      setIsMediumViewport(matches);
      if (matches) setMediumExpanded(false);
    };
    sync(mql.matches);
    const onChange = (ev: MediaQueryListEvent) => sync(ev.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const [storedPins, keepPins] = useStoredText(PINS_KEY);
  const pins = useMemo(() => parsePins(storedPins), [storedPins]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [toastNote, setToastNote] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState<string[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onResize = () => keepMode('normal');
    window.addEventListener('sawt-sidebar-resize', onResize);
    return () => window.removeEventListener('sawt-sidebar-resize', onResize);
  }, [keepMode]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    if (!toastNote) return;
    const t = setTimeout(() => setToastNote(''), 2500);
    return () => clearTimeout(t);
  }, [toastNote]);

  const togglePin = useCallback((pinId: string) => {
    const current = parsePins(storedPins);
    let next: string[];
    if (current.includes(pinId)) {
      next = current.filter(id => id !== pinId);
      setToastNote('تم إلغاء التثبيت');
    } else if (current.length >= MAX_PINS) {
      setToastNote(`يمكن تثبيت ${MAX_PINS} عناصر كحد أقصى في المكتبة`);
      return;
    } else {
      next = [pinId, ...current];
      setToastNote('تم التثبيت في أعلى المكتبة');
    }
    keepPins(JSON.stringify(next));
  }, [storedPins, keepPins]);

  const sharePath = useCallback((path: string) => {
    const url = new URL(path, window.location.origin).toString();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => setToastNote('تم نسخ الرابط'),
        () => setToastNote('تعذّر نسخ الرابط'),
      );
    }
  }, []);

  // Track recency map for "recent-played" sorting
  const recentOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    recentTracks.forEach((t, idx) => {
      if (t.reciterId && !map.has(`reciter:${t.reciterId}`)) map.set(`reciter:${t.reciterId}`, idx);
      if (!map.has(`track:${t.id}`)) map.set(`track:${t.id}`, idx);
    });
    return map;
  }, [recentTracks]);

  const normQuery = normalizeArabic(searchQuery);
  const matchesQuery = useCallback(
    (...fields: (string | null | undefined)[]) => {
      if (!normQuery) return true;
      return fields.some(f => (f ? matchesArabic(f, searchQuery) : false));
    },
    [normQuery, searchQuery],
  );

  const sortPlaylists = useCallback(
    (list: Playlist[]) => {
      const rankPin = (id: string) => {
        const idx = pins.indexOf(`playlist:${id}`);
        return idx === -1 ? 999 : idx;
      };
      const base = [...list];
      if (sort === 'name') {
        base.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      } else if (sort === 'creator') {
        base.sort((a, b) => creatorOf(a).localeCompare(creatorOf(b), 'ar') || a.name.localeCompare(b.name, 'ar'));
      } else if (sort === 'recent-played') {
        const playlistRecency = (p: Playlist) => {
          let best = 9999;
          for (const t of p.tracks) {
            const r = recentOrderMap.get(`track:${t.id}`);
            if (r !== undefined && r < best) best = r;
          }
          return best;
        };
        base.sort((a, b) => playlistRecency(a) - playlistRecency(b));
      } else {
        base.reverse();
      }
      return base.sort((a, b) => rankPin(a.id) - rankPin(b.id));
    },
    [pins, sort, recentOrderMap],
  );

  const sortFolders = useCallback(
    (list: PlaylistFolder[]) => {
      const rankPin = (id: string) => {
        const idx = pins.indexOf(`folder:${id}`);
        return idx === -1 ? 999 : idx;
      };
      const base = sort === 'name'
        ? [...list].sort((a, b) => a.name.localeCompare(b.name, 'ar'))
        : [...list].reverse();
      return base.sort((a, b) => rankPin(a.id) - rankPin(b.id));
    },
    [pins, sort],
  );

  const sortedReciters = useMemo(() => {
    const rankPin = (id: string) => {
      const idx = pins.indexOf(`reciter:${id}`);
      return idx === -1 ? 999 : idx;
    };
    const filtered = reciters.filter(r => matchesQuery(r.name, 'رادود'));
    const base =
      sort === 'name' || sort === 'creator'
        ? [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'ar'))
        : [...filtered];
    return base.sort((a, b) => rankPin(String(a.id)) - rankPin(String(b.id)));
  }, [reciters, matchesQuery, sort, pins]);

  const filteredFolders = useMemo(
    () =>
      sortFolders(
        folders.filter(f => {
          if (matchesQuery(f.name, 'مجلد')) return true;
          return playlists.some(p => p.folderId === f.id && matchesQuery(p.name, creatorOf(p)));
        }),
      ),
    [folders, playlists, matchesQuery, sortFolders],
  );

  const filteredTopPlaylists = useMemo(
    () => sortPlaylists(playlists.filter(p => !p.folderId && matchesQuery(p.name, creatorOf(p)))),
    [playlists, matchesQuery, sortPlaylists],
  );

  const filteredRecentTracks = useMemo(
    () => recentTracks.filter(t => matchesQuery(t.title, t.artist)).slice(0, RECENT_SHOWN),
    [recentTracks, matchesQuery],
  );

  const showLikesRow = matchesQuery('المفضلة', 'الاعجابات', 'قائمة تشغيل');

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeDialog = useCallback(() => setDialog(null), []);

  const openUnder = (
    el: HTMLElement,
    key: string,
    label: string,
    items: MenuItem[],
    viewPicker?: Menu['viewPicker'],
  ) => {
    opener.current = el;
    setMenu(m => (m?.key === key ? null : { key, label, items, viewPicker, ...under(el) }));
  };

  const openAtPointer = (e: React.MouseEvent<HTMLElement>, key: string, label: string, items: MenuItem[]) => {
    e.preventDefault();
    const row = e.currentTarget.querySelector<HTMLElement>('.lib-row') ?? e.currentTarget;
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : under(row);
    opener.current = row;
    setMenu({ key, label, items, ...at });
  };

  const createItems: MenuItem[] = [
    { label: 'رفع مقطع', hint: 'شارك مقاطعك مع المستمعين', icon: <Upload size={20} />, onClick: () => router.push('/upload') },
    { label: 'قائمة تشغيل', hint: 'اجمع فيها المقاطع التي تختارها', icon: <ListMusic size={20} />, onClick: () => setDialog({ kind: 'new-playlist' }) },
    { label: 'مجلّد', hint: 'رتّب فيه قوائمك', icon: <Folder size={20} />, divider: true, onClick: () => setDialog({ kind: 'new-folder' }) },
  ];

  const sortItems: MenuItem[] = [
    { sectionTitle: 'الترتيب حسب', label: SORT_LABELS['recent-played'], checked: sort === 'recent-played', onClick: () => keepSort('recent-played') },
    { label: SORT_LABELS.recent, checked: sort === 'recent', onClick: () => keepSort('recent') },
    { label: SORT_LABELS.name, checked: sort === 'name', onClick: () => keepSort('name') },
    { label: SORT_LABELS.creator, checked: sort === 'creator', onClick: () => keepSort('creator') },
  ];

  const playlistItems = (p: Playlist): MenuItem[] => {
    const pinId = `playlist:${p.id}`;
    const isPinned = pins.includes(pinId);
    const playable = p.tracks.map(getTrackData).filter(t => t.audioUrl);
    return [
      ...(playable.length
        ? [{ label: 'تشغيل القائمة', icon: <Play size={16} />, onClick: () => playQueue(playable, 0) }]
        : []),
      {
        label: isPinned ? 'إلغاء التثبيت' : 'تثبيت في الأعلى',
        icon: isPinned ? <PinOff size={16} /> : <Pin size={16} />,
        onClick: () => togglePin(pinId),
      },
      { label: 'تغيير الاسم', icon: <Pencil size={16} />, onClick: () => setDialog({ kind: 'rename-playlist', id: p.id, name: p.name }) },
      ...folders
        .filter(f => f.id !== p.folderId)
        .map(f => ({
          label: `نقل إلى «${f.name}»`,
          icon: <FolderInput size={16} />,
          onClick: () => movePlaylistToFolder(p.id, f.id),
        })),
      { label: 'نقل إلى مجلد جديد', icon: <FolderPlus size={16} />, onClick: () => setDialog({ kind: 'new-folder', move: p.id }) },
      ...(p.folderId ? [{ label: 'إخراج من المجلد', icon: <FolderOutput size={16} />, onClick: () => movePlaylistToFolder(p.id, null) }] : []),
      { label: 'نسخ رابط القائمة', icon: <Link2 size={16} />, onClick: () => sharePath(`/playlists?id=${p.id}`) },
      { label: 'حذف القائمة', icon: <Trash2 size={16} />, danger: true, divider: true, onClick: () => setDialog({ kind: 'delete-playlist', id: p.id, name: p.name }) },
    ];
  };

  const folderItems = (f: PlaylistFolder): MenuItem[] => {
    const pinId = `folder:${f.id}`;
    const isPinned = pins.includes(pinId);
    return [
      {
        label: isPinned ? 'إلغاء التثبيت' : 'تثبيت في الأعلى',
        icon: isPinned ? <PinOff size={16} /> : <Pin size={16} />,
        onClick: () => togglePin(pinId),
      },
      { label: 'تغيير الاسم', icon: <Pencil size={16} />, onClick: () => setDialog({ kind: 'rename-folder', id: f.id, name: f.name }) },
      {
        label: 'حذف المجلد',
        hint: 'تبقى قوائمه في مكتبتك',
        icon: <Trash2 size={16} />,
        danger: true,
        divider: true,
        onClick: () => {
          deleteFolder(f.id);
          const nextPins = pins.filter(p => p !== pinId);
          if (nextPins.length !== pins.length) keepPins(JSON.stringify(nextPins));
        },
      },
    ];
  };

  const reciterItems = (r: { id: string | number; name: string }): MenuItem[] => {
    const pinId = `reciter:${r.id}`;
    const isPinned = pins.includes(pinId);
    return [
      {
        label: isPinned ? 'إلغاء التثبيت' : 'تثبيت في الأعلى',
        icon: isPinned ? <PinOff size={16} /> : <Pin size={16} />,
        onClick: () => togglePin(pinId),
      },
      { label: 'فتح صفحة الرادود', icon: <UserRound size={16} />, onClick: () => router.push(`/reciter?id=${r.id}`) },
      { label: 'نسخ رابط الرادود', icon: <Link2 size={16} />, onClick: () => sharePath(`/reciter?id=${r.id}`) },
    ];
  };

  const named = (name: string) => {
    if (!dialog) return;
    if (dialog.kind === 'new-playlist') {
      router.push(`/playlists?id=${createPlaylist(name)}`);
    } else if (dialog.kind === 'new-folder') {
      const id = createFolder(name);
      if (dialog.move) {
        movePlaylistToFolder(dialog.move, id);
        setOpen(o => [...o, id]);
      }
    } else if (dialog.kind === 'rename-playlist') {
      renamePlaylist(dialog.id, name);
    } else if (dialog.kind === 'rename-folder') {
      renameFolder(dialog.id, name);
    }
    setDialog(null);
  };

  const removePlaylist = (id: string) => {
    deletePlaylist(id);
    const nextPins = pins.filter(p => p !== `playlist:${id}`);
    if (nextPins.length !== pins.length) keepPins(JSON.stringify(nextPins));
    setDialog(null);
    if (window.location.pathname.startsWith('/playlists') && new URLSearchParams(window.location.search).get('id') === id) {
      router.push(ALL_PLAYLISTS);
    }
  };

  const dropTarget = (folderId: string | null) => {
    const accepts = (e: React.DragEvent) => {
      const p = playlists.find(x => x.id === dragged);
      if (!p) return false;
      e.stopPropagation();
      if ((p.folderId ?? null) === folderId) {
        setDropOn(null);
        return false;
      }
      e.preventDefault();
      return true;
    };
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!accepts(e)) return;
        e.dataTransfer.dropEffect = 'move';
        setDropOn(folderId ?? '');
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropOn(d => (d === (folderId ?? '') ? null : d));
      },
      onDrop: (e: React.DragEvent) => {
        if (!accepts(e) || !dragged) return;
        setDropOn(null);
        movePlaylistToFolder(dragged, folderId);
      },
    };
  };

  const isCollapsed = isMediumViewport ? !mediumExpanded : sizeMode === 'collapsed';
  const isExpanded = !isMediumViewport && sizeMode === 'expanded';
  const toggleCollapse = () => {
    if (isMediumViewport) {
      setMediumExpanded(prev => !prev);
    } else {
      keepMode(isCollapsed ? 'normal' : 'collapsed');
    }
  };
  const isGrid = !isCollapsed && (view === 'grid' || view === 'compact-grid');
  const isCompactList = !isCollapsed && view === 'compact-list';
  const activeViewIcon = VIEW_OPTIONS.find(v => v.id === view)?.icon ?? <List size={15} />;

  const playlistRow = (p: Playlist) => {
    const cover = coverOf(p);
    const key = `playlist:${p.id}`;
    const isPinned = pins.includes(key);
    const label = `خيارات «${p.name}»`;
    return (
      <li
        key={p.id}
        className="lib-item"
        draggable
        onDragStart={e => {
          e.dataTransfer.setData(DRAG_TYPE, p.id);
          e.dataTransfer.effectAllowed = 'move';
          setDragged(p.id);
        }}
        onDragEnd={() => {
          setDragged(null);
          setDropOn(null);
        }}
        onContextMenu={e => openAtPointer(e, key, label, playlistItems(p))}
      >
        <Link href={`/playlists?id=${p.id}`} prefetch={false} className="lib-row" draggable={false} title={p.name}>
          {!isCompactList ? (
            <span className="lib-cover">
              {cover ? <img src={thumb(cover, isGrid ? 240 : 96)} alt="" loading="lazy" draggable={false} /> : <ListMusic size={22} />}
            </span>
          ) : null}
          {!isCollapsed ? (
            <span className="lib-text">
              <span className="lib-name">
                {isPinned ? <Pin size={12} className="lib-pin" aria-hidden="true" /> : null}
                {p.name}
              </span>
              <span className="lib-sub">
                قائمة تشغيل • {p.tracks.length ? countOf(p.tracks.length, TRACKS) : 'فارغة'}
              </span>
            </span>
          ) : null}
        </Link>
        {!isCollapsed && !isGrid ? (
          <MoreButton label={label} open={menu?.key === key} onOpen={el => openUnder(el, key, label, playlistItems(p))} />
        ) : null}
      </li>
    );
  };

  const folderRow = (f: PlaylistFolder) => {
    const inside = sortPlaylists(playlists.filter(p => p.folderId === f.id && matchesQuery(p.name, creatorOf(p))));
    const isOpen = open.includes(f.id) || (!!normQuery && inside.length > 0);
    const key = `folder:${f.id}`;
    const isPinned = pins.includes(key);
    const label = `خيارات مجلد «${f.name}»`;
    return (
      <li key={f.id} className={`lib-folder${dropOn === f.id ? ' is-drop' : ''}`} {...dropTarget(f.id)}>
        <div className="lib-item" onContextMenu={e => openAtPointer(e, key, label, folderItems(f))}>
          <button
            type="button"
            className="lib-row"
            aria-expanded={isOpen}
            title={f.name}
            onClick={() => {
              if (isCollapsed) {
                if (isMediumViewport) setMediumExpanded(true);
                else keepMode('normal');
              }
              setOpen(o => (isOpen ? o.filter(id => id !== f.id) : [...o, f.id]));
            }}
          >
            {!isCompactList ? (
              <span className="lib-cover is-folder">
                <Folder size={24} />
              </span>
            ) : null}
            {!isCollapsed ? (
              <>
                <span className="lib-text">
                  <span className="lib-name is-strong">
                    {isPinned ? <Pin size={12} className="lib-pin" aria-hidden="true" /> : null}
                    {f.name}
                  </span>
                  <span className="lib-sub">مجلّد • {inside.length ? countOf(inside.length, PLAYLISTS) : 'فارغ'}</span>
                </span>
                {!isGrid ? <ChevronDown size={16} className={`lib-chevron${isOpen ? ' is-open' : ''}`} aria-hidden="true" /> : null}
              </>
            ) : null}
          </button>
          {!isCollapsed && !isGrid ? (
            <MoreButton label={label} open={menu?.key === key} onOpen={el => openUnder(el, key, label, folderItems(f))} />
          ) : null}
        </div>
        {!isCollapsed && isOpen ? (
          <ul className="lib-nested">
            {inside.map(playlistRow)}
            {inside.length ? null : <li className="lib-note">اسحب قائمة إلى هنا، أو انقلها إليه من خياراتها</li>}
          </ul>
        ) : null}
      </li>
    );
  };

  const showLists = filter === null || filter === 'playlists';
  const showReciters = filter === null || filter === 'reciters';
  const showRecent = (filter === null || filter === 'recent') && (recentTracks.length > 0 || filter === 'recent');

  const noSearchMatches =
    Boolean(normQuery) &&
    (!showLists || (!showLikesRow && filteredFolders.length === 0 && filteredTopPlaylists.length === 0)) &&
    (!showReciters || sortedReciters.length === 0) &&
    (!showRecent || filteredRecentTracks.length === 0);

  const listClass = `lib-list${isGrid ? ` is-${view}` : ''}${isCompactList ? ' is-compact-list' : ''}`;

  return (
    <aside
      className={`sidebar${isCollapsed ? ' is-collapsed' : ''}${isExpanded ? ' is-expanded' : ''}`}
      aria-label="المكتبة الصوتية"
    >
      <div className="sidebar-header lib-header">
        <div className="lib-title-group">
          <button
            type="button"
            className="lib-icon"
            aria-label={isCollapsed ? 'توسيع المكتبة' : 'طي المكتبة'}
            title={isCollapsed ? 'توسيع المكتبة' : 'طي المكتبة'}
            onClick={toggleCollapse}
          >
            {isCollapsed ? <PanelRightOpen size={20} /> : <Library size={22} />}
          </button>
          {!isCollapsed ? (
            <Link href={ALL_PLAYLISTS} prefetch={false} className="lib-title">
              <span>المكتبة الصوتية</span>
            </Link>
          ) : null}
        </div>

        <div className="lib-actions">
          <button
            type="button"
            className={`lib-icon${!isCollapsed ? ' lib-create-pill' : ''}`}
            aria-label="إنشاء"
            title="إنشاء قائمة أو مجلد أو رفع مقطع"
            aria-haspopup="menu"
            aria-expanded={menu?.key === 'create'}
            onClick={e => openUnder(e.currentTarget, 'create', 'إنشاء', createItems)}
          >
            <Plus size={18} />
            {!isCollapsed ? <span>إنشاء</span> : null}
          </button>

          {!isCollapsed && !isMediumViewport ? (
            <button
              type="button"
              className="lib-icon"
              aria-label={isExpanded ? 'إرجاع حجم المكتبة' : 'توسيع المكتبة بالكامل'}
              title={isExpanded ? 'إرجاع حجم المكتبة' : 'توسيع المكتبة بالكامل'}
              onClick={() => keepMode(isExpanded ? 'normal' : 'expanded')}
            >
              {isExpanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
          ) : null}
        </div>
      </div>

      {!isCollapsed ? (
        <div className="lib-chips" role="group" aria-label="ما يظهر في مكتبتك">
          {filter !== null ? (
            <button
              type="button"
              className="lib-chip lib-chip-clear"
              aria-label="إلغاء التصفية"
              title="إلغاء التصفية"
              onClick={() => setFilter(null)}
            >
              <X size={14} />
            </button>
          ) : null}
          {(['playlists', 'reciters'] as const).map(f => (
            <button
              key={f}
              type="button"
              className={`lib-chip${filter === f ? ' is-on' : ''}`}
              aria-pressed={filter === f}
              onClick={() => setFilter(filter === f ? null : f)}
            >
              {f === 'playlists' ? 'قوائم التشغيل' : 'الرواديد'}
            </button>
          ))}
          {recentTracks.length > 0 ? (
            <button
              type="button"
              className={`lib-chip${filter === 'recent' ? ' is-on' : ''}`}
              aria-pressed={filter === 'recent'}
              onClick={() => setFilter(filter === 'recent' ? null : 'recent')}
            >
              الأخيرة
            </button>
          ) : null}
        </div>
      ) : null}

      <div className={`sidebar-content lib-content${dropOn === '' ? ' is-drop' : ''}`} {...dropTarget(null)}>
        {!isCollapsed ? (
          <div className="lib-bar">
            <div className={`lib-search${searchOpen || searchQuery ? ' is-open' : ''}`}>
              <button
                type="button"
                className="lib-search-toggle"
                aria-label="ابحث في مكتبتك"
                title="ابحث في مكتبتك"
                onClick={() => setSearchOpen(o => !o)}
              >
                <Search size={15} />
              </button>
              {searchOpen || searchQuery ? (
                <>
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="lib-search-input"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        setSearchQuery('');
                        setSearchOpen(false);
                      }
                    }}
                    placeholder="ابحث في مكتبتك..."
                    aria-label="ابحث في مكتبتك"
                  />
                  <button
                    type="button"
                    className="lib-search-clear"
                    aria-label="مسح البحث"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchOpen(false);
                    }}
                  >
                    <X size={14} />
                  </button>
                </>
              ) : null}
            </div>

            <button
              type="button"
              className="lib-sort"
              aria-label={`الترتيب وطريقة العرض: ${SORT_LABELS[sort]}`}
              aria-haspopup="menu"
              aria-expanded={menu?.key === 'sort'}
              onClick={e =>
                openUnder(e.currentTarget, 'sort', 'الترتيب وطريقة العرض', sortItems, {
                  current: view,
                  onSelect: v => keepView(v),
                })
              }
            >
              {!(searchOpen || searchQuery) ? <span>{SORT_LABELS[sort]}</span> : null}
              {activeViewIcon}
            </button>
          </div>
        ) : null}

        {toastNote ? (
          <div className="lib-toast" role="status">
            {toastNote}
          </div>
        ) : null}

        {noSearchMatches ? (
          <div className="lib-empty">
            <span className="empty-ornament empty-ornament--sm" aria-hidden="true" />
            <p>لم نجد «{searchQuery.trim()}» في مكتبتك.</p>
          </div>
        ) : (
          <>
            {showLists ? (
              <ul className={listClass}>
                {showLikesRow ? (
                  <li className="lib-item">
                    <Link href="/playlists?id=likes" prefetch={false} className="lib-row" title="المفضلة">
                      {!isCompactList ? (
                        <span className="lib-cover is-likes">
                          <Heart size={22} fill="currentColor" strokeWidth={0} />
                        </span>
                      ) : null}
                      {!isCollapsed ? (
                        <span className="lib-text">
                          <span className="lib-name is-strong">المفضلة</span>
                          <span className="lib-sub">
                            <Pin size={12} className="lib-pin" aria-hidden="true" />
                            قائمة تشغيل • {likedTracks.length ? countOf(likedTracks.length, TRACKS) : 'لا مقاطع بعد'}
                          </span>
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ) : null}
                {filteredFolders.map(folderRow)}
                {filteredTopPlaylists.map(playlistRow)}
              </ul>
            ) : null}

            {showReciters && (sortedReciters.length > 0 || (filter === 'reciters' && !normQuery)) ? (
              <section aria-labelledby="lib-reciters">
                {!isCollapsed ? (
                  <h3 id="lib-reciters" className="lib-heading">
                    رواديد استمعت إليهم
                  </h3>
                ) : null}
                {sortedReciters.length ? (
                  <ul className={listClass}>
                    {sortedReciters.map(r => {
                      const key = `reciter:${r.id}`;
                      const isPinned = pins.includes(key);
                      const label = `خيارات «${r.name}»`;
                      return (
                        <li
                          key={r.id}
                          className="lib-item"
                          onContextMenu={e => openAtPointer(e, key, label, reciterItems(r))}
                        >
                          <Link href={`/reciter?id=${r.id}`} prefetch={false} className="lib-row" title={r.name}>
                            {!isCompactList ? (
                              <span className="lib-cover is-round">
                                {r.image_url ? (
                                  <img src={thumb(r.image_url, isGrid ? 240 : 96)} alt="" loading="lazy" />
                                ) : (
                                  <UserRound size={22} />
                                )}
                              </span>
                            ) : null}
                            {!isCollapsed ? (
                              <span className="lib-text">
                                <span className="lib-name">
                                  {isPinned ? <Pin size={12} className="lib-pin" aria-hidden="true" /> : null}
                                  {r.name}
                                </span>
                                <span className="lib-sub">رادود</span>
                              </span>
                            ) : null}
                          </Link>
                          {!isCollapsed && !isGrid ? (
                            <MoreButton label={label} open={menu?.key === key} onOpen={el => openUnder(el, key, label, reciterItems(r))} />
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : !isCollapsed ? (
                  <div className="lib-empty">
                    <span className="empty-ornament empty-ornament--sm" aria-hidden="true" />
                    <p>استمع إلى المقاطع، فيظهر هنا رواديدها.</p>
                  </div>
                ) : null}
              </section>
            ) : null}

            {showRecent && filteredRecentTracks.length > 0 ? (
              <section aria-labelledby="lib-recent">
                {!isCollapsed ? (
                  <h3 id="lib-recent" className="lib-heading">
                    استمعت إليها مؤخراً
                  </h3>
                ) : null}
                <ul className={listClass}>
                  {filteredRecentTracks.map(t => (
                    <li key={t.id} className="lib-item">
                      <Link href={`/track?id=${t.id}`} prefetch={false} className="lib-row" title={t.title}>
                        {!isCompactList ? (
                          <span className="lib-cover">
                            {t.imageUrl ? (
                              <img src={thumb(t.imageUrl, isGrid ? 240 : 96)} alt="" loading="lazy" />
                            ) : (
                              <Music size={22} />
                            )}
                          </span>
                        ) : null}
                        {!isCollapsed ? (
                          <span className="lib-text">
                            <span className="lib-name">{t.title}</span>
                            <span className="lib-sub">مقطع • {t.artist}</span>
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      {menu ? <LibraryMenu key={`${menu.key}@${menu.x},${menu.y}`} menu={menu} returnTo={opener} onClose={closeMenu} /> : null}

      {dialog?.kind === 'delete-playlist' ? (
        <LibraryDialog title="حذف القائمة؟" returnTo={opener} onClose={closeDialog}>
          <p className="lib-dialog-text">ستُحذف «{dialog.name}» من مكتبتك، ولا يمكن التراجع عن ذلك.</p>
          <div className="lib-dialog-actions">
            <button type="button" className="btn-outline lib-danger" onClick={() => removePlaylist(dialog.id)}>
              حذف
            </button>
            <button type="button" className="btn-outline" onClick={closeDialog} autoFocus>
              إلغاء
            </button>
          </div>
        </LibraryDialog>
      ) : dialog ? (
        <LibraryDialog title={NAMING[dialog.kind].title} returnTo={opener} onClose={closeDialog}>
          <NameForm
            initial={'name' in dialog ? dialog.name : ''}
            hint={NAMING[dialog.kind].hint}
            action={NAMING[dialog.kind].action}
            onSubmit={named}
            onCancel={closeDialog}
          />
        </LibraryDialog>
      ) : null}
    </aside>
  );
}
