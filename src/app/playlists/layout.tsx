import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

// The page itself runs in the browser; its title and description come from here.
// What it shows is the visitor's own (or nothing before they sign in): not for
// search results, but its links are
export const metadata: Metadata = ownPage(
  '/playlists',
  'قوائم التشغيل | صوت الأحزان',
  'قوائم التشغيل التي جمعتها في صوت الأحزان.',
  { robots: { index: false, follow: true } },
);

export default function PlaylistsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
