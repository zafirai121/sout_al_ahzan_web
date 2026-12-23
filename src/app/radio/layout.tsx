import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

// The page itself runs in the browser; its title, description and canonical
// come from here. Parameterized stations (/radio?ids=...) are marked
// noindex, follow at the edge by functions/radio.js while keeping this canonical.
export const metadata: Metadata = ownPage(
  '/radio',
  'الراديو | صوت الأحزان',
  'محطات صوت الأحزان: مقاطع رادودك المفضّل بلا توقف، مختارة عشوائياً في كل مرة.',
);

export default function RadioLayout({ children }: { children: React.ReactNode }) {
  return children;
}
