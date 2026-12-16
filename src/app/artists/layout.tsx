import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/artists', 'للرواديد والمنشدين | صوت الأحزان', 'انضم إلى منصة صوت الأحزان رادوداً أو منشداً، لتصل قصائدك إلى مستمعي المنصة.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
