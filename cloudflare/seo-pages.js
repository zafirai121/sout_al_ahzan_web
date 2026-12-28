// The words a track's and a reciter's page carry in their HTML for search
// engines (functions/track.js, functions/reciter.js). Each track page carries
// a distinct title, natural Arabic metadata summary (release, category, year,
// duration, date added), semantic links to its reciter and category, and its
// neighbour tracks so pages of one reciter clearly differ from each other.
import { escapeHtml, SITE_NAME } from './seo.js';

const H2 = 'style="font-size:22px;margin:24px 0 8px"';
const link = (t) => `<li><a href="/track?id=${t.id}">${escapeHtml(t.name)}</a></li>`;
const list = (tracks) => `<ul style="padding-inline-start:20px">${tracks.map(link).join('')}</ul>`;
const section = (title, tracks) => (tracks.length ? `<section><h2 ${H2}>${escapeHtml(title)}</h2>${list(tracks)}</section>` : '');

/** "4:05" as schema.org's duration ("PT4M5S"); null for an unknown length. */
export function isoDuration(value) {
  if (typeof value !== 'string' || !/^\d+(:\d{2}){1,2}$/.test(value)) return null;
  const parts = value.split(':').map(Number);
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts];
  if (h + m + s === 0) return null;
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s ? `${s}S` : ''}`;
}

/** A day as Arabic readers write it ("29 أكتوبر 2026"); '' when there is none. */
export function arabicDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}

/**
 * Distinct, natural <title> for a track page so two uploads sharing the same
 * title and reciter (e.g. an album edition vs a single upload) never emit
 * identical <title> tags.
 */
export function trackTitle({ name, artist, album, occasion, year, category, duration }) {
  const cleanName = (name || 'قصيدة').trim();
  const cleanArtist = (artist || '').trim();
  const cleanAlbum = (album || '').trim();
  const cleanOccasion = (occasion || '').trim();
  const cleanYear = (year || '').trim();
  const cleanCategory = (category || '').trim();
  const cleanDuration = (duration || '').trim();

  let qualifier = '';
  if (cleanAlbum) {
    if (cleanAlbum !== cleanName) {
      qualifier = cleanYear && !cleanAlbum.includes(cleanYear)
        ? `إصدار ${cleanAlbum} ${cleanYear}`
        : `إصدار ${cleanAlbum}`;
    } else if (cleanYear) {
      qualifier = `إصدار ${cleanYear}`;
    } else {
      qualifier = cleanDuration ? `إصدار ${cleanAlbum}، ${cleanDuration}` : `إصدار ${cleanAlbum}`;
    }
  } else {
    const parts = [cleanCategory, cleanOccasion, cleanYear, cleanDuration].filter(Boolean);
    if (parts.length) qualifier = parts.join('، ');
  }

  const head = qualifier ? `${cleanName} (${qualifier})` : cleanName;
  return cleanArtist ? `${head} - ${cleanArtist} | ${SITE_NAME}` : `${head} | ${SITE_NAME}`;
}

/** One natural Arabic summary of what makes this track unique: reciter, category, release, occasion, year, place, duration and date. */
export function trackAbout({ name, artist, category, album, occasion, year, location, duration, date }) {
  let about = `«${name}»`;
  if (category) about += `، من ${category}`;
  if (artist) about += `، بصوت ${artist}`;
  if (album) about += `، من إصدار «${album}»`;
  if (occasion) about += `، في ${occasion}`;
  if (year) about += `، سنة ${year}`;
  if (location) about += `، ${location}`;
  if (duration) about += `، بمدة ${duration}`;
  about += '.';
  if (date) about += ` أُضيف إلى المكتبة في ${date}.`;
  return about;
}

/** A track page's own HTML: breadcrumb, semantic metadata links, unique description, lyrics excerpt (when present), and neighbours. */
export function trackContent({ name, artist, reciterId, category, categorySlug, album, duration, about, lyrics, release, before, after, popular }) {
  const reciter = artist ? (reciterId ? `<a href="/reciter?id=${reciterId}">${escapeHtml(artist)}</a>` : escapeHtml(artist)) : '';
  const categoryEl = category
    ? (categorySlug ? `<a href="/category/${escapeHtml(categorySlug)}">${escapeHtml(category)}</a>` : escapeHtml(category))
    : '';
  const facts = [reciter, categoryEl, album ? `إصدار «${escapeHtml(album)}»` : '', duration ? `<span dir="ltr">${escapeHtml(duration)}</span>` : '']
    .filter(Boolean).join(' • ');
  const trailParts = [
    '<a href="/">الرئيسية</a>',
    ...(categoryEl ? [categoryEl] : []),
    ...(reciter ? [reciter] : []),
    escapeHtml(name),
  ];
  const trail = `<nav aria-label="مسار الصفحة" style="color:#b3b3b3;margin:0 0 12px">${trailParts.join(' › ')}</nav>`;

  const cleanLyrics = typeof lyrics === 'string' ? lyrics.trim() : '';
  const lyricsHtml = cleanLyrics
    ? `<section><h2 ${H2}>كلمات القصيدة</h2><p style="white-space:pre-line">${escapeHtml(cleanLyrics.slice(0, 1200))}${cleanLyrics.length > 1200 ? '…' : ''}</p></section>`
    : '';

  return (
    `<article dir="rtl">${trail}` +
    `<h1 style="font-size:32px;margin:0 0 8px">${escapeHtml(name)}</h1>` +
    (facts ? `<p style="color:#b3b3b3;margin:0 0 16px">${facts}</p>` : '') +
    `<p>${escapeHtml(about)}</p>` +
    lyricsHtml +
    (album ? section(`من إصدار «${album}»`, release) : '') +
    (artist && (before.length || after.length) ? section(`قبلها وبعدها في مكتبة ${artist}`, [...before, ...after]) : '') +
    (artist ? section(`الأكثر استماعاً لـ${artist}`, popular) : '') +
    `</article>`
  );
}

/** A reciter page's own HTML: every one of their tracks, release by release, the rest after them. */
export function reciterContent({ name, about, tracks }) {
  const releases = new Map();
  const rest = [];
  for (const t of tracks) {
    const album = (t.album || '').trim();
    if (!album) rest.push(t);
    else if (releases.has(album)) releases.get(album).push(t);
    else releases.set(album, [t]);
  }
  return (
    `<article dir="rtl">` +
    `<nav aria-label="مسار الصفحة" style="color:#b3b3b3;margin:0 0 12px"><a href="/">الرئيسية</a> › <a href="/explore?type=reciters">الرواديد</a> › ${escapeHtml(name)}</nav>` +
    `<h1 style="font-size:32px;margin:0 0 8px">${escapeHtml(name)}</h1>` +
    `<p>${escapeHtml(about)}</p>` +
    [...releases].map(([album, list]) => section(`إصدار «${album}»`, list)).join('') +
    section(releases.size ? 'مقاطع أخرى' : `قصائد ${name}`, rest) +
    `</article>`
  );
}
