// /sitemap.xml — as the library's job made it ready (cloudflare/ready_pages.js),
// so a crawler's visit reads nothing of the database. With none ready of the
// day it is built live from Supabase, with parallel batched pagination; and
// with that failing, the ready one however old, or the static sitemap
// (src/app/sitemap.ts). Kept at the edge an hour (caches.default).
import { SUPABASE_URL, SUPABASE_KEY, SITE_URL } from '../cloudflare/seo.js';
import { readyPages } from '../cloudflare/ready_pages.js';
import { sitemapXml } from '../cloudflare/sitemap.js';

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

const send = (body) => new Response(body, {
  headers: {
    'content-type': 'application/xml; charset=utf-8',
    'cache-control': `public, max-age=${CACHE_TTL}, s-maxage=${CACHE_TTL}, stale-while-revalidate=86400`,
  },
});

/** The whole sitemap: ready made, or from the database when there is none of the day; null when neither can be had */
async function sitemap(env) {
  const ready = await readyPages(env);
  const kept = ready?.fresh ? await ready.sitemap() : null;
  if (kept) return send(kept);
  try {
    const [tracks, reciters] = await Promise.all([
      fetchAll('audio_library', 'id,created_at,reciter_id,reciter_name', 'file_url=not.is.null&file_url=neq.'),
      fetchAll('reciters', 'id,name,created_at'),
    ]);
    return send(sitemapXml(tracks, reciters));
  } catch {
    const old = await ready?.sitemap();
    return old ? send(old) : null;
  }
}

export async function onRequestGet({ request, env, next, waitUntil }) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(`${SITE_URL}/sitemap.xml`, { method: 'GET' });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const response = await sitemap(env);
  if (!response) {
    const fallback = await next();
    const headers = new Headers(fallback.headers);
    headers.set('content-type', 'application/xml; charset=utf-8');
    headers.set('cache-control', 'public, max-age=300');
    return new Response(fallback.body, { status: fallback.status, headers });
  }

  if (cache && request.method === 'GET') {
    const store = cache.put(cacheKey, response.clone());
    if (typeof waitUntil === 'function') waitUntil(store);
    else await store;
  }

  return response;
}
