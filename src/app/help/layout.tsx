import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/help', 'المساعدة | صوت الأحزان', 'مركز المساعدة في منصة صوت الأحزان: الحساب، والتشغيل، وتطبيق الهاتف، والتواصل.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
