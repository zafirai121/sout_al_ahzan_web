// /explore?type=recent|popular|reciters — inject distinct per-view SEO tags
// (title, description, canonical, og:url, BreadcrumbList JSON-LD) and initial
// semantic HTML at the edge. Bare /explore and unknown ?type=... values
// canonicalize cleanly to https://web.soutalahzan.com/explore?type=recent.
import { SITE_URL, SITE_NAME, escapeHtml, withSeo } from '../cloudflare/seo.js';

const VIEWS = {
  recent: {
    heading: 'أحدث الإصدارات',
    title: `أحدث الإصدارات | ${SITE_NAME}`,
    description: `آخر ما أُضيف إلى مكتبة ${SITE_NAME} من لطميات وقصائد حسينية ومواليد وأدعية، الأحدث أولاً بجودة عالية.`,
    lead: 'آخر ما أُضيف إلى المنصة، الأحدث أولاً.',
    path: '/explore?type=recent',
  },
  popular: {
    heading: 'الأكثر استماعاً',
    title: `الأكثر استماعاً | ${SITE_NAME}`,
    description: `المقاطع والقصائد الحسينية الأكثر استماعاً على منصة ${SITE_NAME} بأصوات أشهر الرواديد بجودة عالية.`,
    lead: 'المقاطع التي استمع إليها الناس أكثر من غيرها.',
    path: '/explore?type=popular',
  },
  reciters: {
    heading: 'كل الرواديد',
    title: `كل الرواديد | ${SITE_NAME}`,
    description: `تصفّح قائمة رواديد ومنشدي منصة ${SITE_NAME} واستمع إلى قصائدهم وإصداراتهم بجودة عالية.`,
    lead: 'رواديد المنصة ومنشدوها، بترتيب الحروف.',
    path: '/explore?type=reciters',
  },
};

const OTHER_LINKS = [
  ['أحدث الإصدارات', '/explore?type=recent'],
  ['الأكثر استماعاً', '/explore?type=popular'],
  ['كل الرواديد', '/explore?type=reciters'],
  ['قصائد حسينية', '/category/hussainiya_poems'],
  ['مواليد', '/category/muwalid'],
  ['نعي', '/category/naei'],
  ['أدعية ومناجاة', '/category/dua'],
  ['زيارات', '/category/ziyarat'],
];

export async function onRequestGet({ request, next }) {
  const response = await next();
  if (!response.headers.get('content-type')?.includes('text/html')) {
    return response;
  }

  const rawType = new URL(request.url).searchParams.get('type');
  const kind = rawType === 'popular' || rawType === 'reciters' ? rawType : 'recent';
  const view = VIEWS[kind];
  const url = `${SITE_URL}${view.path}`;

  const linksHtml = OTHER_LINKS
    .filter(([, href]) => href !== view.path)
    .map(([label, href]) => `<li><a href="${href}">${escapeHtml(label)}</a></li>`)
    .join('');

  const content =
    `<article dir="rtl">` +
    `<nav aria-label="مسار الصفحة" style="color:#b3b3b3;margin:0 0 12px"><a href="/">الرئيسية</a> › ${escapeHtml(view.heading)}</nav>` +
    `<h1 style="font-size:32px;margin:0 0 8px">${escapeHtml(view.heading)}</h1>` +
    `<p>${escapeHtml(view.description)}</p>` +
    `<section><h2 style="font-size:22px;margin:24px 0 8px">تصفّح المزيد</h2><ul style="padding-inline-start:20px">${linksHtml}</ul></section>` +
    `</article>`;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: SITE_NAME, item: SITE_URL },
      { '@type': 'ListItem', position: 2, name: view.heading, item: url },
    ],
  };

  return withSeo(response, {
    title: view.title,
    description: view.description,
    url,
    image: `${SITE_URL}/og-image.png`,
    type: 'website',
    jsonLd,
    content,
  });
}
