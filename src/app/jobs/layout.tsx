import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/jobs', 'الوظائف | صوت الأحزان', 'لا توجد وظائف متاحة حالياً في منصة صوت الأحزان.', {
  // Closed for now (see page.tsx): kept out of search engines too
  robots: { index: false, follow: true },
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
