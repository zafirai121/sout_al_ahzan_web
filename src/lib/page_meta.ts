import type { Metadata } from 'next';

// A page's own address for search engines (canonical) and for a shared link
// (og:url), with its own title and description in the shared card. Next.js
// merges a page's metadata over the site's one key at a time: a page that set
// nothing kept the site's openGraph, whose url is the home page, so every
// shared policy, contact or help page pointed to the home page.
// (tests: scripts/site/page_meta.test.mjs)

export const SITE_URL = 'https://web.soutalahzan.com';

/** The picture shown with a shared link (public/og-image.png, 1200 × 630) */
export const SHARE_IMAGE = { url: `${SITE_URL}/og-image.png`, width: 1200, height: 630, alt: 'صوت الأحزان' };

/** Metadata for the page at [path] (e.g. '/privacy-policy'); [extra] is added as it is (robots…) */
export function ownPage(path: string, title: string, description: string, extra: Metadata = {}): Metadata {
  const url = SITE_URL + path;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, siteName: 'صوت الأحزان', locale: 'ar_SA', type: 'website', images: [SHARE_IMAGE] },
    twitter: { card: 'summary_large_image', title, description, images: [SHARE_IMAGE.url] },
    ...extra,
  };
}
