import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

// Search results are lists of other pages: search engines should follow their
// links, not show the lists themselves.
export const metadata: Metadata = ownPage(
  '/search',
  'البحث | صوت الأحزان',
  'ابحث في مكتبة صوت الأحزان عن القصائد واللطميات والرواديد والأقسام.',
  { robots: { index: false, follow: true } },
);

export default function SearchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
