import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/contact', 'اتصل بنا | صوت الأحزان', 'تواصل مع فريق منصة صوت الأحزان: أرسل رسالة، أو راسلنا على البريد الإلكتروني.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
