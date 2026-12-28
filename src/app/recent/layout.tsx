import type { Metadata } from 'next';

// An older address of «أحدث الإصدارات» (it goes on to /explore?type=recent):
// the tab already has that page's title while it goes, not the site's for a
// moment (W10); and search engines are pointed to the page itself
export const metadata: Metadata = {
  title: 'أحدث الإصدارات | صوت الأحزان',
  alternates: { canonical: 'https://web.soutalahzan.com/explore?type=recent' },
  robots: { index: false, follow: true },
  openGraph: null,
  twitter: null,
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
