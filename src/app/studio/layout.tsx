import type { Metadata, Viewport } from 'next';
import React from 'react';

// The studio installs as an app of its own (public/studio-manifest.json: its own
// name, icon and scope), apart from the site's; for the admin only, so not
// listed for search engines (robots.ts says the same)
export const metadata: Metadata = {
  title: 'استوديو الكلمات | صوت الأحزان',
  description: 'مزامنة كلمات القصائد مع صوت الرادود يدوياً.',
  robots: { index: false, follow: false },
  manifest: '/studio-manifest.json',
  icons: {
    icon: [{ url: '/studio-192.png', sizes: '192x192', type: 'image/png' }],
    apple: '/studio-180.png',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'الاستوديو',
  },
};

export const viewport: Viewport = {
  themeColor: '#121212',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return children;
}
