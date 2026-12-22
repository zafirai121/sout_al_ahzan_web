import { MetadataRoute } from 'next';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // /settings, /account and /profile carry <meta name="robots" content="noindex, follow">
      // so Googlebot must be allowed to crawl them to read noindex instead of
      // warning "Indexed, though blocked by robots.txt". /developers was removed
      // and returns HTTP 404 + noindex.
      disallow: ['/admin', '/studio'],
    },
    sitemap: 'https://web.soutalahzan.com/sitemap.xml',
  };
}
