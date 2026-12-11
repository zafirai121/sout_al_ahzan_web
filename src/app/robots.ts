import { MetadataRoute } from 'next';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    // /settings, /account and /profile are left open on purpose: each carries a
    // noindex tag (their layout.tsx), and Google only sees that tag on a page it
    // may read. Blocked here, they were "indexed, though blocked by robots.txt"
    rules: {
      userAgent: '*',
      allow: '/',
    },
    sitemap: 'https://web.soutalahzan.com/sitemap.xml',
  };
}
