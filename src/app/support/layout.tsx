import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/support', 'الدعم الفني | صوت الأحزان', 'فريق الدعم الفني لمنصة صوت الأحزان، والأسئلة الشائعة عن الحساب والتشغيل والتنزيل.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
