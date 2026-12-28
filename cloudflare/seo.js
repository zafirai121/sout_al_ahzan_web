// Shared helpers for the Cloudflare Pages Functions in /functions.
// The site is a static export, so track/reciter pages ship the same generic
// <head> for every id. These helpers fill in per-item SEO tags at the edge.

export const SUPABASE_URL = 'https://ckhtndmrcypkqrpjlzli.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_8jeopxp1S7VUh8hj0B6syA_4rSIaJuN';

export const SITE_URL = 'https://web.soutalahzan.com';
export const SITE_NAME = 'صوت الأحزان';

const DEFAULT_QUERY_TIMEOUT_MS = 6000;

export async function query(path, cacheTtl = 300, timeoutMs = DEFAULT_QUERY_TIMEOUT_MS) {
  const init = {
    headers: { apikey: SUPABASE_KEY },
    cf: { cacheTtl, cacheEverything: true },
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && timeoutMs > 0) {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, init);
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  return res.json();
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function isValidId(id) {
  return typeof id === 'string' && /^\d{1,12}$/.test(id);
}

// The track/reciter pages export no title/description/OpenGraph/Twitter
// metadata (see src/app/track/page.tsx), so every tag here is appended, not patched.
// Any leftover generic tags are removed so there is exactly one of each.
// `content`: the page's own words (its title, reciter, lyrics, links to more)
// as HTML, put where the page shows "جاري التحميل..." until its script has
// drawn it ([data-seo-slot]). Search engines read the page from there; the
// script then draws the page over it (that part is drawn in the browser only:
// React replaces it, it does not try to match it).
export function withSeo(response, { title, description, url, image, type, jsonLd, content, status, robots, extraHeaders }) {
  const meta = (attr, key, value) => `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;

  // The page comes with no title of its own (src/app/track/page.tsx): its title is this one
  let extra =
    `<title>${escapeHtml(title)}</title>` +
    meta('name', 'description', description) +
    `<link rel="canonical" href="${escapeHtml(url)}">` +
    (robots ? meta('name', 'robots', robots) : '') +
    meta('property', 'og:title', title) +
    meta('property', 'og:description', description) +
    meta('property', 'og:url', url) +
    meta('property', 'og:type', type) +
    meta('property', 'og:site_name', SITE_NAME) +
    meta('property', 'og:locale', 'ar_SA') +
    meta('name', 'twitter:card', image ? 'summary_large_image' : 'summary') +
    meta('name', 'twitter:title', title) +
    meta('name', 'twitter:description', description);
  if (image) {
    extra += meta('property', 'og:image', image) + meta('name', 'twitter:image', image);
  }
  if (jsonLd) {
    extra += `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`;
  }

  const remove = { element(el) { el.remove(); } };
  let rewriter = new HTMLRewriter()
    .on('title', remove)
    .on('meta[name="description"]', remove)
    .on('link[rel="canonical"]', remove)
    .on('meta[property^="og:"]', remove)
    .on('meta[name^="twitter:"]', remove);
  if (robots) {
    rewriter = rewriter.on('meta[name="robots"]', remove);
  }
  rewriter = rewriter.on('head', { element(el) { el.append(extra, { html: true }); } });
  if (content) {
    rewriter = rewriter.on('[data-seo-slot]', {
      element(el) {
        el.setAttribute('style', 'padding:24px 24px 40px;line-height:1.8');
        el.setInnerContent(content, { html: true });
      },
    });
  }
  const transformed = rewriter.transform(response);
  if (!status && !robots && !extraHeaders) return transformed;
  const headers = new Headers(transformed.headers);
  if (robots) headers.set('X-Robots-Tag', robots);
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  // A page for an id that is not (or no longer) in the library says so
  return new Response(transformed.body, { status: status || transformed.status, headers });
}

// The library's category values, as the apps name them
const CATEGORY_NAMES = {
  hussainiya_poems: 'قصائد حسينية', latmiya: 'لطميات', nazla: 'لطميات', shoor: 'شور', dua: 'أدعية ومناجاة', adhkar: 'أدعية ومناجاة',
  muwalid: 'مواليد', naei: 'نعي', quran: 'القرآن الكريم', ziyarat: 'زيارات', nasheed: 'أناشيد إسلامية', anasheed: 'أناشيد إسلامية',
  variety: 'منوعات', lectures: 'محاضرات',
};
export const categoryName = (value) => (value ? CATEGORY_NAMES[value] || (/[\u0600-\u06FF]/.test(value) ? value : '') : '');

// Maps stored category values (English codes or Arabic labels) to canonical /category/<slug> routes
const CATEGORY_SLUGS = {
  hussainiya_poems: 'hussainiya_poems', 'قصائد حسينية': 'hussainiya_poems', 'لطميات وقصائد': 'hussainiya_poems',
  'لطمية': 'hussainiya_poems', 'لطميات': 'hussainiya_poems', latmiya: 'hussainiya_poems', nazla: 'hussainiya_poems', shoor: 'hussainiya_poems', 'شور': 'hussainiya_poems',
  muwalid: 'muwalid', 'مواليد': 'muwalid',
  naei: 'naei', 'نعي': 'naei',
  dua: 'dua', 'أدعية ومناجاة': 'dua', 'أدعية': 'dua', adhkar: 'dua',
  quran: 'quran', 'قرآن': 'quran', 'القرآن الكريم': 'quran',
  ziyarat: 'ziyarat', 'زيارات': 'ziyarat',
  lectures: 'lectures', 'محاضرات': 'lectures',
  variety: 'variety', 'منوعات': 'variety',
  nasheed: 'nasheed', anasheed: 'nasheed', 'أناشيد': 'nasheed', 'أناشيد إسلامية': 'nasheed',
};
export const categorySlug = (value) => (typeof value === 'string' ? CATEGORY_SLUGS[value.trim().toLowerCase()] || CATEGORY_SLUGS[value.trim()] || '' : '');

// A list of tracks as links to their pages
export const trackLinks = (tracks) =>
  `<ul style="padding-inline-start:20px">${tracks
    .map((t) => `<li><a href="/track?id=${t.id}">${escapeHtml(t.name)}</a></li>`)
    .join('')}</ul>`;
