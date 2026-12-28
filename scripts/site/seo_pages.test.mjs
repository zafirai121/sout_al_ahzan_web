import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { categorySlug } from '../../cloudflare/seo.js';
import { arabicDate, isoDuration, reciterContent, trackAbout, trackContent, trackTitle } from '../../cloudflare/seo-pages.js';
import { onRequestGet as exploreGet } from '../../functions/explore.js';
import { onRequestGet as radioGet } from '../../functions/radio.js';
import { onRequestGet as reciterGet } from '../../functions/reciter.js';
import { onRequestGet as sitemapGet } from '../../functions/sitemap.xml.js';
import { onRequestGet as trackGet } from '../../functions/track.js';

test('durationAsSchemaWantsIt', () => {
  assert.equal(isoDuration('4:05'), 'PT4M5S');
  assert.equal(isoDuration('1:02:03'), 'PT1H2M3S');
  assert.equal(isoDuration('0:00'), null);
  assert.equal(isoDuration(''), null);
});

test('dateInArabicWithItsOwnDigits', () => {
  assert.equal(arabicDate('2026-10-29T03:35:14Z'), '29 أكتوبر 2026');
  assert.equal(arabicDate(null), '');
});

test('aboutSaysWhatOnlyThisTrackHas', () => {
  const about = trackAbout({ name: 'يوم الحرب', artist: 'محمد حجيرات', category: 'قصائد حسينية', album: 'عرس الشهادة', year: '1446', date: '29 أكتوبر 2026' });
  assert.match(about, /«يوم الحرب»/);
  assert.match(about, /محمد حجيرات/);
  assert.match(about, /إصدار «عرس الشهادة»/);
  assert.match(about, /1446/);
  assert.match(about, /29 أكتوبر 2026/);
  assert.doesNotMatch(trackAbout({ name: 'س', artist: 'ر' }), /إصدار|undefined|null/);
});

const page = {
  id: 10, name: 'يوم <الحرب>', artist: 'محمد حجيرات', reciterId: 254, category: 'قصائد حسينية', album: 'عرس الشهادة', duration: '4:05',
  about: 'نبذة',
  release: [{ id: 11, name: 'زينب' }],
  before: [{ id: 9, name: 'قبلها' }],
  after: [{ id: 12, name: 'بعدها' }],
  popular: [{ id: 3, name: 'الأشهر' }],
};

test('trackPageHasItsOwnNeighbours', () => {
  const html = trackContent(page);
  assert.match(html, /<h1[^>]*>يوم &lt;الحرب&gt;<\/h1>/);
  assert.match(html, /href="\/reciter\?id=254"/);
  assert.match(html, /من إصدار «عرس الشهادة»[\s\S]*href="\/track\?id=11"/);
  assert.match(html, /href="\/track\?id=9"[\s\S]*href="\/track\?id=12"/);
  assert.match(html, /href="\/track\?id=3"/);
});

test('noEmptySections', () => {
  const html = trackContent({ ...page, album: '', release: [], before: [], after: [], popular: [] });
  assert.doesNotMatch(html, /إصدار|قبلها وبعدها|الأكثر استماعاً/);
});

test('reciterPageListsEveryTrackByRelease', () => {
  const tracks = [
    { id: 1, name: 'أ', album: 'عرس الشهادة' },
    { id: 2, name: 'ب', album: '' },
    { id: 3, name: 'ج', album: 'عرس الشهادة' },
    { id: 4, name: 'د', album: 'هداك الله' },
  ];
  const html = reciterContent({ name: 'محمد حجيرات', about: 'نبذة', tracks });
  assert.match(html, /<h1[^>]*>محمد حجيرات<\/h1>/);
  assert.match(html, /إصدار «عرس الشهادة»[\s\S]*track\?id=1[\s\S]*track\?id=3/);
  assert.match(html, /إصدار «هداك الله»[\s\S]*track\?id=4/);
  assert.match(html, /مقاطع أخرى[\s\S]*track\?id=2/);
  assert.equal((html.match(/href="\/track\?id=/g) || []).length, 4);
});

test('trackTitleDistinguishesSameNameAndReciterTracks', () => {
  const t21009 = trackTitle({
    name: 'دموع مصابك', artist: 'محمد باقر الخاقاني',
    album: 'دموع مصابك', year: '2026', category: 'قصائد حسينية', duration: '7:31',
  });
  const t27535 = trackTitle({
    name: 'دموع مصابك', artist: 'محمد باقر الخاقاني',
    album: '', year: '', category: 'قصائد حسينية', duration: '7:32',
  });
  assert.notEqual(t21009, t27535);
  assert.match(t21009, /إصدار 2026/);
  assert.match(t27535, /قصائد حسينية/);
  assert.match(t27535, /7:32/);
  const diffAlbum = trackTitle({
    name: 'يوم الحرب', artist: 'محمد حجيرات',
    album: 'عرس الشهادة', year: '1446', category: 'قصائد حسينية', duration: '4:05',
  });
  assert.equal(diffAlbum, 'يوم الحرب (إصدار عرس الشهادة 1446) - محمد حجيرات | صوت الأحزان');

  const withOccasion = trackTitle({
    name: 'يا حسين', artist: 'باسم الكربلائي',
    album: '', occasion: 'ليلة العاشر', year: '1446', category: 'قصائد حسينية', duration: '6:10',
  });
  assert.equal(withOccasion, 'يا حسين (قصائد حسينية، ليلة العاشر، 1446، 6:10) - باسم الكربلائي | صوت الأحزان');
});

test('categorySlugMapsEnglishAndArabicValues', () => {
  assert.equal(categorySlug('hussainiya_poems'), 'hussainiya_poems');
  assert.equal(categorySlug('قصائد حسينية'), 'hussainiya_poems');
  assert.equal(categorySlug('أدعية ومناجاة'), 'dua');
  assert.equal(categorySlug('مواليد'), 'muwalid');
  assert.equal(categorySlug('unknown'), '');
});

test('trackContentLinksCategoryAndIncludesLyricsAndDuration', () => {
  const about = trackAbout({ name: 'دموع مصابك', artist: 'محمد باقر الخاقاني', category: 'قصائد حسينية', duration: '7:32' });
  assert.match(about, /بمدة 7:32/);
  const html = trackContent({
    ...page,
    categorySlug: 'hussainiya_poems',
    lyrics: 'يا دمع عيني\nعلى المصاب',
  });
  assert.match(html, /href="\/category\/hussainiya_poems"/);
  assert.match(html, /كلمات القصيدة[\s\S]*يا دمع عيني/);
});

test('radioFunctionCanonicalizesIdsQueriesWithoutNoindex', async () => {
  const baseHtml =
    '<html><head><title>الراديو</title>' +
    '<link rel="canonical" href="https://web.soutalahzan.com/radio"/>' +
    '<meta property="og:url" content="https://web.soutalahzan.com/radio"/>' +
    '</head><body></body></html>';
  const restoreRewriter = installHeadAndSlotRewriter(baseHtml);
  try {
    const next = async () => new Response(baseHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });

    const cleanRes = await radioGet({ request: new Request('https://web.soutalahzan.com/radio'), next });
    const cleanHtml = await cleanRes.text();
    assert.equal(cleanRes.headers.get('x-robots-tag'), null);
    assert.equal((cleanHtml.match(/rel="canonical"/g) || []).length, 1);
    assert.match(cleanHtml, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/radio">/);
    assert.match(cleanHtml, /<meta property="og:url" content="https:\/\/web\.soutalahzan\.com\/radio">/);
    assert.doesNotMatch(cleanHtml, /noindex/);

    const idsRes = await radioGet({ request: new Request('https://web.soutalahzan.com/radio?ids=2,14'), next });
    const idsHtml = await idsRes.text();
    assert.equal(idsRes.status, 200);
    assert.equal(idsRes.headers.get('x-robots-tag'), null);
    assert.match(idsHtml, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/radio">/);
    assert.match(idsHtml, /<meta property="og:url" content="https:\/\/web\.soutalahzan\.com\/radio">/);
    assert.equal((idsHtml.match(/rel="canonical"/g) || []).length, 1);
    assert.equal((idsHtml.match(/property="og:url"/g) || []).length, 1);
    assert.doesNotMatch(idsHtml, /noindex/);
  } finally {
    restoreRewriter();
  }
});

// Helper HTMLRewriter mock that preserves rewritten HTML in Response body for functions/track.js & reciter.js
function installHeadAndSlotRewriter(baseHtml) {
  const prev = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = class {
    constructor() { this.handlers = []; }
    on(selector, handler) { this.handlers.push([selector, handler]); return this; }
    transform(response) {
      let out = baseHtml;
      for (const [sel, h] of this.handlers) {
        if (sel === 'title') out = out.replace(/<title>[\s\S]*?<\/title>/gi, '');
        else if (sel === 'meta[name="description"]') out = out.replace(/<meta\b[^>]*name="description"[^>]*\/?>/gi, '');
        else if (sel === 'link[rel="canonical"]') out = out.replace(/<link\b[^>]*rel="canonical"[^>]*\/?>/gi, '');
        else if (sel === 'meta[name="robots"]') out = out.replace(/<meta\b[^>]*name="robots"[^>]*\/?>/gi, '');
        else if (sel === 'meta[property="og:url"]') out = out.replace(/<meta\b[^>]*property="og:url"[^>]*\/?>/gi, '');
        else if (sel === 'meta[property^="og:"]') out = out.replace(/<meta\b[^>]*property="og:[^"]*"[^>]*\/?>/gi, '');
        else if (sel === 'meta[name^="twitter:"]') out = out.replace(/<meta\b[^>]*name="twitter:[^"]*"[^>]*\/?>/gi, '');
        else if (sel === 'head') h.element({ append(chunk) { out = out.replace('</head>', `${chunk}</head>`); } });
        else if (sel === '[data-seo-slot]') h.element({
          setAttribute() {},
          setInnerContent(html) { out = out.replace(/<div data-seo-slot="[^"]*">[\s\S]*?<\/div>/, `<div data-seo-slot="filled">${html}</div>`); },
        });
      }
      return new Response(out, { status: response.status, headers: response.headers });
    }
  };
  return () => { globalThis.HTMLRewriter = prev; };
}

test('trackFunctionEmitsDistinctTitlesRichContentAndCanonicalFor21009And27535', async () => {
  const baseHtml = '<html><head><title>صوت الأحزان</title></head><body><div data-seo-slot="track">جاري التحميل...</div></body></html>';
  const restoreRewriter = installHeadAndSlotRewriter(baseHtml);
  const prevFetch = globalThis.fetch;

  const db = {
    21009: {
      id: 21009, title: '001 - دموع مصابك', reciter_name: 'محمد باقر الخاقاني', reciter_id: 14,
      image_url: 'https://soutalahzan.com/a.jpg', category: 'hussainiya_poems', duration: '7:31',
      created_at: '2026-11-02T17:28:16Z', lyrics: null, album: 'دموع مصابك', occasion: null, year: '2026', location: null,
    },
    27535: {
      id: 27535, title: 'دموع مصابك', reciter_name: 'محمد باقر الخاقاني', reciter_id: 14,
      image_url: 'https://soutalahzan.com/b.jpg', category: 'قصائد حسينية', duration: '7:32',
      created_at: '2026-11-13T06:15:51Z', lyrics: null, album: null, occasion: null, year: null, location: null,
    },
  };

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/audio_library?id=eq.21009')) return Response.json([db[21009]]);
    if (u.includes('/audio_library?id=eq.27535')) return Response.json([db[27535]]);
    if (u.includes('/reciters?id=eq.14')) return Response.json([{ id: 14 }]);
    return Response.json([]);
  };

  try {
    const next = async () => new Response(baseHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const r1 = await trackGet({ request: new Request('https://web.soutalahzan.com/track?id=21009&utm_source=test'), next });
    const r2 = await trackGet({ request: new Request('https://web.soutalahzan.com/track?id=27535'), next });
    const h1 = await r1.text();
    const h2 = await r2.text();

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const title1 = h1.match(/<title>(.*?)<\/title>/)?.[1];
    const title2 = h2.match(/<title>(.*?)<\/title>/)?.[1];
    assert.notEqual(title1, title2);
    assert.match(title1, /إصدار 2026/);
    assert.match(title2, /قصائد حسينية، 7:32/);
    assert.match(h1, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/track\?id=21009">/);
    assert.match(h2, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/track\?id=27535">/);
    assert.match(h1, /href="\/category\/hussainiya_poems"/);
    assert.match(h2, /href="\/category\/hussainiya_poems"/);
    assert.match(h1, /"MusicRecording"/);
    assert.match(h1, /"BreadcrumbList"/);

    // Invalid id returns 404 + noindex, follow (no soft 404)
    const rBad = await trackGet({ request: new Request('https://web.soutalahzan.com/track'), next });
    assert.equal(rBad.status, 404);
    assert.equal(rBad.headers.get('x-robots-tag'), 'noindex, follow');
  } finally {
    globalThis.fetch = prevFetch;
    restoreRewriter();
  }
});

test('reciterFunctionHandlesAlbumFilterWithout404AndCanonicalizesToReciter', async () => {
  const baseHtml = '<html><head><title>صوت الأحزان</title></head><body><div data-seo-slot="reciter">جاري التحميل...</div></body></html>';
  const restoreRewriter = installHeadAndSlotRewriter(baseHtml);
  const prevFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/reciters?id=eq.14')) return Response.json([{ id: 14, name: 'محمد باقر الخاقاني', image_url: 'https://soutalahzan.com/r.jpg' }]);
    if (u.includes('/audio_library?reciter_id=eq.14')) return Response.json([{ id: 21009, title: 'دموع مصابك', album: 'دموع مصابك' }]);
    return Response.json([]);
  };

  try {
    const next = async () => new Response(baseHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const rClean = await reciterGet({ request: new Request('https://web.soutalahzan.com/reciter?id=14'), next });
    assert.equal(rClean.status, 200);
    assert.equal(rClean.headers.get('x-robots-tag'), null);
    const hClean = await rClean.text();
    assert.match(hClean, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/reciter\?id=14">/);
    assert.doesNotMatch(hClean, /noindex/);

    const rAlbum = await reciterGet({ request: new Request('https://web.soutalahzan.com/reciter?id=14&album=%D8%BA%D9%8A%D8%B1-%D9%85%D9%88%D8%AC%D9%88%D8%AF'), next });
    assert.equal(rAlbum.status, 200);
    assert.equal(rAlbum.headers.get('x-robots-tag'), null);
    const hAlbum = await rAlbum.text();
    assert.match(hAlbum, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/reciter\?id=14">/);
    assert.doesNotMatch(hAlbum, /noindex/);
    assert.match(hAlbum, /"BreadcrumbList"/);
  } finally {
    globalThis.fetch = prevFetch;
    restoreRewriter();
  }
});

test('trackAndReciterReturn503WithCanonicalWhenSupabaseFails', async () => {
  const baseHtml = '<html><head></head><body><div data-seo-slot="track">جاري التحميل...</div></body></html>';
  const restoreRewriter = installHeadAndSlotRewriter(baseHtml);
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Supabase timeout'); };

  try {
    const next = async () => new Response(baseHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });

    const tr = await trackGet({ request: new Request('https://web.soutalahzan.com/track?id=0021009'), next });
    assert.equal(tr.status, 503);
    assert.equal(tr.headers.get('retry-after'), '300');
    assert.equal(tr.headers.get('cache-control'), 'private, no-store');
    assert.equal(tr.headers.get('x-robots-tag'), null);
    const th = await tr.text();
    assert.match(th, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/track\?id=21009">/);
    assert.doesNotMatch(th, /noindex/);

    const rr = await reciterGet({ request: new Request('https://web.soutalahzan.com/reciter?id=14'), next });
    assert.equal(rr.status, 503);
    assert.equal(rr.headers.get('retry-after'), '300');
    assert.equal(rr.headers.get('cache-control'), 'private, no-store');
    assert.equal(rr.headers.get('x-robots-tag'), null);
    const rh = await rr.text();
    assert.match(rh, /<link rel="canonical" href="https:\/\/web\.soutalahzan\.com\/reciter\?id=14">/);
    assert.doesNotMatch(rh, /noindex/);
  } finally {
    globalThis.fetch = prevFetch;
    restoreRewriter();
  }
});

test('exploreFunctionSetsPerTypeCanonicalOgUrlAndContent', async () => {
  const baseHtml = '<html><head><title>استكشف</title><meta property="og:url" content="https://web.soutalahzan.com"/></head><body><div data-seo-slot="explore"></div></body></html>';
  const restoreRewriter = installHeadAndSlotRewriter(baseHtml);
  try {
    const next = async () => new Response(baseHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });

    const cases = [
      ['/explore', 'https://web.soutalahzan.com/explore?type=recent', 'أحدث الإصدارات | صوت الأحزان'],
      ['/explore?type=recent&utm_source=x', 'https://web.soutalahzan.com/explore?type=recent', 'أحدث الإصدارات | صوت الأحزان'],
      ['/explore?type=popular', 'https://web.soutalahzan.com/explore?type=popular', 'الأكثر استماعاً | صوت الأحزان'],
      ['/explore?type=reciters', 'https://web.soutalahzan.com/explore?type=reciters', 'كل الرواديد | صوت الأحزان'],
      ['/explore?type=unknown', 'https://web.soutalahzan.com/explore?type=recent', 'أحدث الإصدارات | صوت الأحزان'],
    ];
    for (const [path, canonical, expectedTitle] of cases) {
      const res = await exploreGet({ request: new Request(`https://web.soutalahzan.com${path}`), next });
      assert.equal(res.status, 200, path);
      const html = await res.text();
      assert.ok(html.includes(`<title>${expectedTitle}</title>`), `${path} title`);
      assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`), `${path} canonical`);
      assert.ok(html.includes(`<meta property="og:url" content="${canonical}">`), `${path} og:url`);
      assert.match(html, /"BreadcrumbList"/, path);
      assert.match(html, /<h1[^>]*>/, path);
    }
  } finally {
    restoreRewriter();
  }
});

test('sitemapFunctionUsesParallelBatchesExcludesInvalidUrlsAndCaches', async () => {
  const prevFetch = globalThis.fetch;
  const prevCaches = globalThis.caches;
  const store = new Map();
  let fetchCalls = 0;

  globalThis.caches = {
    default: {
      async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
      async put(req, res) { store.set(req.url, res); },
    },
  };
  globalThis.fetch = async (url) => {
    fetchCalls++;
    const u = String(url);
    if (u.includes('/reciters?')) {
      return new Response(JSON.stringify([
        { id: 14, name: 'محمد باقر الخاقاني', created_at: '2026-11-01T00:00:00Z' },
        { id: 99, name: 'مجهول', created_at: '2026-11-01T00:00:00Z' },
        // No track on it: left out (a page left behind when a name was written anew)
        { id: 274, name: 'Haider Al Ebrahimy', created_at: '2026-11-01T00:00:00Z' },
        // Its tracks carry only its name (older uploads): kept
        { id: 31, name: 'باسم الكربلائي', created_at: '2026-11-01T00:00:00Z' },
      ]), { headers: { 'content-type': 'application/json', 'content-range': '0-3/4' } });
    }
    if (u.includes('/audio_library?')) {
      return new Response(JSON.stringify([
        { id: 21009, created_at: '2026-11-02T17:28:16Z', reciter_id: 14, reciter_name: 'محمد باقر الخاقاني' },
        { id: 27535, created_at: '2026-11-13T06:15:51Z', reciter_id: null, reciter_name: 'باسم الكربلائي' },
      ]), { headers: { 'content-type': 'application/json', 'content-range': '0-1/2' } });
    }
    throw new Error('Unexpected fetch ' + u);
  };

  try {
    const res1 = await sitemapGet({
      request: new Request('https://web.soutalahzan.com/sitemap.xml'),
      next: async () => new Response('<urlset/>'),
      waitUntil: () => {},
    });
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('cache-control') || '', /s-maxage=3600/);
    const xml = await res1.text();
    assert.match(xml, /<loc>https:\/\/web\.soutalahzan\.com\/track\?id=21009<\/loc>/);
    assert.match(xml, /<loc>https:\/\/web\.soutalahzan\.com\/track\?id=27535<\/loc>/);
    assert.match(xml, /<loc>https:\/\/web\.soutalahzan\.com\/reciter\?id=14<\/loc>/);
    assert.doesNotMatch(xml, /reciter\?id=99/);
    assert.doesNotMatch(xml, /reciter\?id=274/);
    assert.match(xml, /<loc>https:\/\/web\.soutalahzan\.com\/reciter\?id=31<\/loc>/);
    assert.doesNotMatch(xml, /\?ids=|&amp;album=|\/category\/afrah/);
    assert.equal(fetchCalls, 2);

    // Second request hits edge cache with 0 Supabase fetches
    const res2 = await sitemapGet({
      request: new Request('https://web.soutalahzan.com/sitemap.xml'),
      next: async () => new Response('<urlset/>'),
      waitUntil: () => {},
    });
    assert.equal(res2.status, 200);
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.caches = prevCaches;
  }
});

test('robotsAndRadioStaticExportMatchSeoRules', { skip: !existsSync(new URL('../../out/robots.txt', import.meta.url)) && 'out/ not built' }, () => {
  const root = new URL('../../', import.meta.url);
  const robots = readFileSync(new URL('out/robots.txt', root), 'utf8');
  assert.doesNotMatch(robots, /Disallow:\s*\/developers/i);
  assert.doesNotMatch(robots, /Disallow:\s*\/settings/i);
  assert.doesNotMatch(robots, /Disallow:\s*\/account/i);
  assert.doesNotMatch(robots, /Disallow:\s*\/profile/i);
  assert.match(robots, /Disallow:\s*\/admin/);
  assert.match(robots, /Disallow:\s*\/studio/);

  const radioHtml = readFileSync(new URL('out/radio.html', root), 'utf8');
  assert.ok(radioHtml.includes('<link rel="canonical" href="https://web.soutalahzan.com/radio"/>'));

  const exploreHtml = readFileSync(new URL('out/explore.html', root), 'utf8');
  assert.ok(exploreHtml.includes('<link rel="canonical" href="https://web.soutalahzan.com/explore?type=recent"/>'));
  assert.ok(exploreHtml.includes('<meta property="og:url" content="https://web.soutalahzan.com/explore?type=recent"/>'));

  // No page hides its main SSR content or [data-seo-slot] inside <div hidden id="S:0">
  for (const [file, slot] of [['out/track.html', 'data-seo-slot="track"'], ['out/reciter.html', 'data-seo-slot="reciter"'], ['out/explore.html', 'data-seo-slot="explore"']]) {
    const html = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(html, /<div hidden id="S:0">/, `${file} must not hide content in streaming slot`);
    assert.match(html, new RegExp(`<main class="main-content">[\\s\\S]*${slot}[\\s\\S]*<\\/main>`), `${file} ${slot} inside <main>`);
  }
  for (const file of ['out/index.html', 'out/about.html']) {
    const html = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(html, /<div hidden id="S:0">/, `${file} must not hide content in streaming slot`);
  }

  // /category/afrah is noindex, follow (combined shelf excluded from sitemap); primary categories remain indexable
  const afrahHtml = readFileSync(new URL('out/category/afrah.html', root), 'utf8');
  assert.match(afrahHtml, /name="robots" content="noindex, follow"/);
  const poemsHtml = readFileSync(new URL('out/category/hussainiya_poems.html', root), 'utf8');
  assert.doesNotMatch(poemsHtml, /noindex/);

  // Service pages carry noindex, follow and their own og:url (never leaking homepage og:url)
  for (const p of ['settings', 'account', 'profile', 'search', 'playlists', 'upload']) {
    const html = readFileSync(new URL(`out/${p}.html`, root), 'utf8');
    assert.match(html, /name="robots" content="noindex, follow"/, p);
    assert.ok(html.includes(`<meta property="og:url" content="https://web.soutalahzan.com/${p}"/>`), `${p} og:url`);
  }
});
