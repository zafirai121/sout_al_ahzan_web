import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'تجربة البحث بسطر من القصيدة | صوت الأحزان',
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
