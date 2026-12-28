import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage(
  '/profile',
  'ملفك ومكتبتك | صوت الأحزان',
  'ملفك الشخصي ومكتبتك الصوتية في منصة صوت الأحزان.',
  { robots: { index: false, follow: true } },
);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
