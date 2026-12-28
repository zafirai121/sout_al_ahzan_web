import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage(
  '/account',
  'حسابك | صوت الأحزان',
  'إدارة حسابك الشخصي في منصة صوت الأحزان.',
  { robots: { index: false, follow: true } },
);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
