// /track?id=123 — inject the track's own distinct title/description/image,
// MusicRecording + BreadcrumbList JSON-LD, and semantic SSR HTML into the page
// so search engines see a rich, unique page for every track and reach neighbours.
// The database is asked for the track's own row; the tracks around it come from
// what the library's job made ready (cloudflare/ready_pages.js), and so does the
// row itself, without its words, while the database refuses.
import { SITE_URL, SITE_NAME, query, isValidId, withSeo, categoryName, categorySlug } from '../cloudflare/seo.js';
import { readyPages } from '../cloudflare/ready_pages.js';
import { arabicDate, isoDuration, trackAbout, trackContent, trackTitle } from '../cloudflare/seo-pages.js';
import { shownTitle } from '../cloudflare/titles.js';
import { sendPhoneOn, varyOnUserAgent } from '../cloudflare/phone.js';

const COLUMNS = 'id,title,reciter_name,reciter_id,image_url,category,duration,created_at,lyrics,album,occasion,year,location';
const AROUND = 5;
const POPULAR = 10;
const RELEASE = 40;
const HOUR = 3600;
// A track's own row, kept at the edge this long (the page in the browser reads it fresh)
const TEN_MINUTES = 600;

/** The tracks around one, from all of its reciter's (the oldest first): what the queries below ask the database for */
function around(tracks, track, album) {
  const others = tracks.filter((t) => t.id !== track.id);
  const byCount = (a, b) => (b.listen_count ?? -1) - (a.listen_count ?? -1) || b.id - a.id;
  return [
    album ? others.filter((t) => t.album === album).slice(0, RELEASE) : [],
    others.filter((t) => t.id < track.id).slice(-AROUND).reverse(),
    others.filter((t) => t.id > track.id).slice(0, AROUND),
    [...others].sort(byCount).slice(0, POPULAR + 2 * AROUND),
  ];
}

// A phone is sent on to the web app at once, before the page asks the database
// for anything (cloudflare/phone.js: a whole phone browser only; anything in
// doubt gets the page, whose own script still sends a phone on). Every answer
// varies with the browser asking, so no cache gives one browser's to another.
export async function onRequestGet(context) {
  return sendPhoneOn(context.request, 'track') || varyOnUserAgent(await trackPage(context));
}

async function trackPage({ request, env, next }) {
  const id = new URL(request.url).searchParams.get('id');
  // The page and its track side by side: the id is all both need
  const [response, live, ready] = await Promise.all([
    next(),
    isValidId(id) ? query(`audio_library?id=eq.${id}&select=${COLUMNS}`, TEN_MINUTES).catch(() => null) : null,
    isValidId(id) ? readyPages(env) : null,
  ]);
  if (!response.headers.get('content-type')?.includes('text/html')) {
    return response;
  }
  if (!isValidId(id)) {
    return withSeo(response, {
      title: `المقطع غير موجود | ${SITE_NAME}`,
      description: `رابط المقطع غير صالح في مكتبة ${SITE_NAME}.`,
      url: `${SITE_URL}/track`,
      type: 'website',
      robots: 'noindex, follow',
      status: 404,
    });
  }
  const kept = live === null ? await ready?.track(id) : null;
  const rows = kept ? [kept] : live;
  if (rows === null) {
    // Transient Supabase failure: return 503 with Retry-After + canonical so search
    // engines retry later instead of indexing an empty 200 HTML shell without canonical.
    return withSeo(response, {
      title: `الخدمة غير متاحة مؤقتاً | ${SITE_NAME}`,
      description: `تعذّر تحميل بيانات المقطع مؤقتاً في مكتبة ${SITE_NAME}. يرجى المحاولة لاحقاً.`,
      url: `${SITE_URL}/track?id=${Number(id)}`,
      type: 'website',
      status: 503,
      extraHeaders: { 'Retry-After': '300', 'Cache-Control': 'private, no-store' },
    });
  }
  const [track] = rows;
  if (!track) {
    return withSeo(response, {
      title: `المقطع غير موجود | ${SITE_NAME}`,
      description: `هذا المقطع غير موجود في مكتبة ${SITE_NAME}، ربما حُذف.`,
      url: `${SITE_URL}/track?id=${id}`,
      type: 'website',
      robots: 'noindex, follow',
      status: 404,
    });
  }

  const artist = (track.reciter_name || '').trim();
  const titleOf = (t) => shownTitle(t.title || 'قصيدة', artist) || 'قصيدة';
  // As the apps show it: without junk, and without the reciter's name (which follows it here)
  const name = titleOf(track);
  const album = (track.album || '').trim();
  const category = categoryName(track.category);
  const catSlug = categorySlug(track.category);
  const year = (track.year || '').trim();
  const occasion = (track.occasion || '').trim();
  const location = (track.location || '').trim();
  const lyrics = typeof track.lyrics === 'string' ? track.lyrics.trim() : '';
  // "4:05" as stored ("0:00" and anything else: unknown)
  const duration = isoDuration(track.duration) ? track.duration : '';
  // Canonical strictly matches sitemap.xml format (no trailing slash, no extra params)
  const url = `${SITE_URL}/track?id=${track.id}`;

  // The reciter's page and the tracks around this one, asked for at once
  const reciterId = track.reciter_id ?? null;
  const same = reciterId ? `reciter_id=eq.${reciterId}` : `reciter_name=eq.${encodeURIComponent(artist)}`;
  const list = (path) => query(`audio_library?${same}&${path}&select=id,title`, HOUR).catch(() => []);
  const reciter = artist && reciterId && (ready?.fresh || kept) ? await ready.reciter(reciterId) : null;
  const [reciterRows, release, before, after, popular] = reciter
    ? [[reciter], ...around(reciter.tracks, track, album)]
    : artist ? await Promise.all([
      reciterId
        ? query(`reciters?id=eq.${reciterId}&select=id`, HOUR).catch(() => [])
        : query(`reciters?name=eq.${encodeURIComponent(artist)}&select=id&limit=1`, HOUR).catch(() => []),
      album ? list(`album=eq.${encodeURIComponent(album)}&id=neq.${track.id}&order=id.asc&limit=${RELEASE}`) : [],
      list(`id=lt.${track.id}&order=id.desc&limit=${AROUND}`),
      list(`id=gt.${track.id}&order=id.asc&limit=${AROUND}`),
      list(`id=neq.${track.id}&order=listen_count.desc.nullslast,id.desc&limit=${POPULAR + 2 * AROUND}`),
    ])
    : [[], [], [], [], []];
  const pageId = reciterRows[0]?.id ?? null;
  const named = (items) => items.map((t) => ({ id: t.id, name: titleOf(t) }));
  const shown = new Set([...before, ...after].map((t) => t.id));

  const about = trackAbout({
    name, artist, category, album, occasion, year, location, duration,
    date: arabicDate(track.created_at),
  });
  const listen = `استمع إليه بجودة عالية على منصة ${SITE_NAME}.`;
  // People search by a line of the poem, so lead with its opening words when there are any
  const opening = lyrics.replace(/\s+/g, ' ').slice(0, 110);
  const description = opening ? `${opening}${lyrics.length > 110 ? '…' : ''} — ${about} ${listen}` : `${about} ${listen}`;
  const title = trackTitle({ name, artist, album, occasion, year, category, duration });

  const content = trackContent({
    name, artist, reciterId: pageId, category, categorySlug: catSlug, album, duration,
    about: `${about} ${listen}`,
    lyrics,
    release: named(release),
    before: named([...before].reverse()),
    after: named(after),
    popular: named(popular.filter((t) => !shown.has(t.id))).slice(0, POPULAR),
  });

  const reciterUrl = pageId ? `${SITE_URL}/reciter?id=${pageId}` : null;
  const categoryUrl = catSlug && category ? `${SITE_URL}/category/${catSlug}` : null;
  const breadcrumbItems = [
    { '@type': 'ListItem', position: 1, name: SITE_NAME, item: SITE_URL },
  ];
  if (categoryUrl) {
    breadcrumbItems.push({ '@type': 'ListItem', position: breadcrumbItems.length + 1, name: category, item: categoryUrl });
  }
  if (reciterUrl) {
    breadcrumbItems.push({ '@type': 'ListItem', position: breadcrumbItems.length + 1, name: artist, item: reciterUrl });
  }
  breadcrumbItems.push({ '@type': 'ListItem', position: breadcrumbItems.length + 1, name, item: url });

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'MusicRecording',
      name,
      url,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      description: `${about} ${listen}`,
      inLanguage: 'ar',
      ...(artist && { byArtist: { '@type': 'Person', name: artist, ...(reciterUrl && { url: reciterUrl }) } }),
      ...(album && { inAlbum: { '@type': 'MusicAlbum', name: album } }),
      ...(isoDuration(track.duration) && { duration: isoDuration(track.duration) }),
      ...(track.image_url && { image: track.image_url }),
      ...(category && { genre: category }),
      ...(track.created_at && { datePublished: track.created_at.slice(0, 10) }),
      ...(lyrics && {
        recordingOf: { '@type': 'MusicComposition', name, lyrics: { '@type': 'CreativeWork', text: lyrics } },
      }),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbItems,
    },
  ];

  return withSeo(response, {
    title,
    description,
    url,
    image: track.image_url,
    type: 'music.song',
    jsonLd,
    content,
  });
}
