import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

// Default canonical & og:url for static export; functions/explore.js specializes
// ?type=recent, ?type=popular and ?type=reciters at the edge.
export const metadata: Metadata = ownPage(
  '/explore?type=recent',
  'أحدث الإصدارات | صوت الأحزان',
  'أحدث الإصدارات والأكثر استماعاً وكل رواديد صوت الأحزان.',
);

export default function ExploreLayout({ children }: { children: React.ReactNode }) {
  return children;
}
