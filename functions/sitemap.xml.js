// /sitemap.xml — built live from Supabase with edge caching (caches.default)
// and parallel batched pagination so Googlebot gets a fast, reliable XML
// sitemap instead of waiting on 16+ sequential REST round-trips. Falls back
// cleanly to the static sitemap (src/app/sitemap.ts) if Supabase is unreachable.
import { SUPABASE_URL, SUPABASE_KEY, SITE_URL, escapeHtml, isValidId } from '../cloudflare/seo.js';

const PAGE_SIZE = 1000;
const CONCURRENCY = 5;
const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL = 3600;

async function fetchPage(path, withCount = false) {
  const headers = { apikey: SUPABASE_KEY };
  if (withCount) headers.Prefer = 'count=exact';
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cf: { cacheTtl: CACHE_TTL, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  const rows = await res.json();
  let total = null;
  if (withCount) {
    const range = res.headers.get('content-range') || '';
    const match = range.match(/\/(\d+)$/);
    if (match) total = Number(match[1]);
  }
  return { rows, total };
}

/** Fetch all matching rows quickly: read count on page 0, then fetch remaining pages in parallel batches. */
async function fetchAll(table, select, filter = '') {
  const base = `${table}?select=${select}${filter ? `&${filter}` : ''}&order=id.asc`;
  const first = await fetchPage(`${base}&offset=0&limit=${PAGE_SIZE}`, true);
  const rows = [...first.rows];

  if (first.rows.length < PAGE_SIZE) {
    return rows;
  }

  // Known total from Content-Range -> fetch all remaining offsets in parallel batches
  if (first.total && first.total > PAGE_SIZE) {
    const offsets = [];
    for (let offset = PAGE_SIZE; offset < first.total; offset += PAGE_SIZE) {
      offsets.push(offset);
    }
    for (let i = 0; i < offsets.length; i += CONCURRENCY) {
      const batch = offsets.slice(i, i + CONCURRENCY);
      const pages = await Promise.all(
        batch.map((offset) => fetchPage(`${base}&offset=${offset}&limit=${PAGE_SIZE}`, false)),
      );
      for (const p of pages) rows.push(...p.rows);
    }
    return rows;
  }

  // Fallback if Content-Range omitted total
  for (let offset = PAGE_SIZE; ; offset += PAGE_SIZE) {
    const page = await fetchPage(`${base}&offset=${offset}&limit=${PAGE_SIZE}`, false);
    rows.push(...page.rows);
    if (page.rows.length < PAGE_SIZE) return rows;
  }
}

// Date of the latest SEO template improvement so search engines re-crawl updated track/reciter pages
const PAGES_CHANGED = '2026-12-22';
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

export async function onRequestGet({ request, next, waitUntil }) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(`${SITE_URL}/sitemap.xml`, { method: 'GET' });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  let tracks, reciters;
  try {
    [tracks, reciters] = await Promise.all([
      fetchAll('audio_library', 'id,created_at,reciter_id,reciter_name', 'file_url=not.is.null&file_url=neq.'),
      fetchAll('reciters', 'id,name,created_at'),
    ]);
  } catch {
    const fallback = await next();
    const headers = new Headers(fallback.headers);
    headers.set('content-type', 'application/xml; charset=utf-8');
    headers.set('cache-control', 'public, max-age=300');
    return new Response(fallback.body, { status: fallback.status, headers });
  }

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

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.join('\n') +
    '\n</urlset>\n';

  const response = new Response(xml, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': `public, max-age=${CACHE_TTL}, s-maxage=${CACHE_TTL}, stale-while-revalidate=86400`,
    },
  });

  if (cache && request.method === 'GET') {
    const store = cache.put(cacheKey, response.clone());
    if (typeof waitUntil === 'function') waitUntil(store);
    else await store;
  }

  return response;
}
