// /reciter?id=123 — inject the reciter's own title/description/image, and every
// one of their tracks into the page, release by release (cloudflare/seo-pages.js),
// as links search engines can follow to each track. Parameterized &album=... views
// always return 200 for existing reciters with an explicit canonical -> /reciter?id=<ID>
// (without noindex, avoiding conflicting canonical + noindex signals).
import { SITE_URL, SITE_NAME, query, isValidId, withSeo } from '../cloudflare/seo.js';
import { reciterContent } from '../cloudflare/seo-pages.js';
import { shownTitle } from '../cloudflare/titles.js';
import { sendPhoneOn, varyOnUserAgent } from '../cloudflare/phone.js';

const PAGE = 1000; // Supabase's most rows a request
const HOUR = 3600;

/** Every row [path] matches, a page at a time. */
async function all(path) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await query(`${path}&offset=${offset}&limit=${PAGE}`, HOUR);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

// A phone is sent on to the web app at once, before the page asks the database
// for anything (cloudflare/phone.js: a whole phone browser only; anything in
// doubt gets the page, whose own script still sends a phone on). Every answer
// varies with the browser asking, so no cache gives one browser's to another.
export async function onRequestGet(context) {
  return sendPhoneOn(context.request, 'reciter') || varyOnUserAgent(await reciterPage(context));
}

async function reciterPage({ request, next }) {
  const reqUrl = new URL(request.url);
  const id = reqUrl.searchParams.get('id');

  // The page, the reciter and their tracks side by side: the id is all they need
  const [response, rows, byId] = await Promise.all([
    next(),
    isValidId(id) ? query(`reciters?id=eq.${id}&select=id,name,image_url`, HOUR).catch(() => null) : null,
    // null: the database did not answer (not "no tracks")
    isValidId(id) ? all(`audio_library?reciter_id=eq.${id}&select=id,title,album&order=id.asc`).catch(() => null) : [],
  ]);
  if (!response.headers.get('content-type')?.includes('text/html')) {
    return response;
  }
  if (!isValidId(id)) {
    return withSeo(response, {
      title: `الرادود غير موجود | ${SITE_NAME}`,
      description: `رابط صفحة الرادود غير صالح في مكتبة ${SITE_NAME}.`,
      url: `${SITE_URL}/reciter`,
      type: 'website',
      robots: 'noindex, follow',
      status: 404,
    });
  }
  if (rows === null) {
    // Transient Supabase failure: return 503 with Retry-After + canonical so search
    // engines retry later instead of indexing an empty 200 HTML shell without canonical.
    return withSeo(response, {
      title: `الخدمة غير متاحة مؤقتاً | ${SITE_NAME}`,
      description: `تعذّر تحميل بيانات الرادود مؤقتاً في مكتبة ${SITE_NAME}. يرجى المحاولة لاحقاً.`,
      url: `${SITE_URL}/reciter?id=${Number(id)}`,
      type: 'website',
      status: 503,
      extraHeaders: { 'Retry-After': '300', 'Cache-Control': 'private, no-store' },
    });
  }
  const [reciter] = rows;
  if (!reciter?.name) {
    return withSeo(response, {
      title: `الرادود غير موجود | ${SITE_NAME}`,
      description: `هذا الرادود غير موجود في مكتبة ${SITE_NAME}.`,
      url: `${SITE_URL}/reciter?id=${id}`,
      type: 'website',
      robots: 'noindex, follow',
      status: 404,
    });
  }

  const name = reciter.name.trim();
  // Always canonicalize to the clean reciter URL (even when &album=... is present)
  const url = `${SITE_URL}/reciter?id=${reciter.id}`;
  // Older uploads may carry only the name
  const byName = byId?.length
    ? null
    : await all(`audio_library?reciter_name=eq.${encodeURIComponent(name)}&select=id,title,album&order=id.asc`).catch(() => null);
  const found = byId?.length ? byId : byName?.length ? byName : byId === null || byName === null ? null : [];
  // A page no track is on (both asked, both answered: none), as one left behind when a
  // reciter's name was written anew: not a page for search engines to keep
  if (found !== null && !found.length) {
    return withSeo(response, {
      title: `الرادود غير موجود | ${SITE_NAME}`,
      description: `لا توجد قصائد لهذا الرادود في مكتبة ${SITE_NAME}.`,
      url: `${SITE_URL}/reciter?id=${reciter.id}`,
      type: 'website',
      robots: 'noindex, follow',
      status: 404,
    });
  }
  const tracks = (found ?? []).map((t) => ({ id: t.id, name: shownTitle(t.title || 'قصيدة', name) || 'قصيدة', album: t.album }));
  const releases = new Set(tracks.map((t) => (t.album || '').trim()).filter(Boolean)).size;

  const title = `${name} | ${SITE_NAME}`;
  const counted = tracks.length
    ? ` في المكتبة ${tracks.length} من مقاطعه${releases ? `، في ${releases} من إصداراته وغيرها` : ''}.`
    : '';
  const description = `استمع إلى قصائد ولطميات ${name} على منصة ${SITE_NAME} بجودة عالية.${counted}`;

  return withSeo(response, {
    title,
    description,
    url,
    image: reciter.image_url,
    type: 'profile',
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'Person',
        name,
        url,
        ...(reciter.image_url && { image: reciter.image_url }),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: SITE_NAME, item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: 'الرواديد', item: `${SITE_URL}/explore?type=reciters` },
          { '@type': 'ListItem', position: 3, name, item: url },
        ],
      },
    ],
    content: reciterContent({ name, about: description, tracks }),
  });
}
