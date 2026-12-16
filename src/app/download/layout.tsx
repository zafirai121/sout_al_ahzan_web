import type { Metadata } from 'next';
import { ownPage } from '@/lib/page_meta';

export const metadata: Metadata = ownPage('/download', 'تطبيق الهاتف | صوت الأحزان', 'نزّل تطبيق صوت الأحزان لأندرويد، أو افتح تطبيق الويب على أي هاتف.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
