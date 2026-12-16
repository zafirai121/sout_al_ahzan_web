import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/publishers', 'لوحة الناشرين | صوت الأحزان', 'للناشرين وشركات الإنتاج: رفع الإنتاجات الصوتية الحسينية ونشرها على منصة صوت الأحزان.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
