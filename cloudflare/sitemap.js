// The sitemap's text from the library's rows: written ready by the library's
// job (cloudflare/ready_pages.js), and by functions/sitemap.xml.js from the
// database when there is none ready.
import { SITE_URL, escapeHtml, isValidId } from './seo.js';

// Date of the latest SEO template improvement so search engines re-crawl updated track/reciter pages
const PAGES_CHANGED = '2026-12-28';
const isoDay = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '');
const changed = (createdAt) => {
  const day = isoDay(createdAt);
  return day && day > PAGES_CHANGED ? day : PAGES_CHANGED;
};

// Static canonical pages (no ?ids= or &album= query-filter variants)
const BROWSE = ['/explore?type=recent', '/explore?type=popular', '/explore?type=reciters', '/radio'];
const CATEGORIES = ['hussainiya_poems', 'naei', 'muwalid', 'dua', 'ziyarat', 'quran', 'nasheed', 'lectures', 'variety'];
const ABOUT = ['/about', '/download', '/help', '/support', '/contact', '/artists', '/publishers', '/legal', '/privacy-policy', '/privacy-center', '/cookies', '/ads'];
// A name some uploads were filed under, not a reciter: no page of its own to offer
const NOT_A_RECITER = 'مجهول';

const entry = (loc, lastmod, changefreq, priority) =>
  `<url><loc>${escapeHtml(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}` +
  `<changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;

/** [tracks] with a file to play ({ id, created_at, reciter_id, reciter_name }) and [reciters] ({ id, name, created_at }), oldest first. */
export function sitemapXml(tracks, reciters) {
  // A reciter's page is offered only with a track on it (by its id, or older ones by its name): an
  // empty page (one left behind when a name was written anew) answers search engines "not found"
  const withTracks = new Set(tracks.map((t) => String(t.reciter_id ?? '')).filter(Boolean));
  const namesOnTracks = new Set(tracks.map((t) => String(t.reciter_name ?? '').trim()).filter(Boolean));
  const validReciters = reciters.filter((r) => isValidId(String(r.id)) && r.name?.trim() && r.name.trim() !== NOT_A_RECITER
    && (withTracks.has(String(r.id)) || namesOnTracks.has(r.name.trim())));
  const validTracks = tracks.filter((t) => isValidId(String(t.id)));

  const urls = [
    entry(SITE_URL, PAGES_CHANGED, 'daily', '1.0'),
    ...BROWSE.map((path) => entry(`${SITE_URL}${path}`, null, 'daily', '0.9')),
    ...CATEGORIES.map((id) => entry(`${SITE_URL}/category/${id}`, null, 'daily', '0.9')),
    ...validReciters.map((r) => entry(`${SITE_URL}/reciter?id=${r.id}`, changed(r.created_at), 'weekly', '0.8')),
    ...validTracks.map((t) => entry(`${SITE_URL}/track?id=${t.id}`, changed(t.created_at), 'monthly', '0.7')),
    ...ABOUT.map((path) => entry(`${SITE_URL}${path}`, null, 'monthly', '0.4')),
  ];

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.join('\n') +
    '\n</urlset>\n';
}
