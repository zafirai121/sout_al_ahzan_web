'use client'

import { resized } from '@/utils/image';

// next/image loader (see images.loaderFile in next.config.ts). `width` is
// already in real pixels (next/image accounts for screen density). Nothing is
// resized on request: our covers' small copy, or the image as stored
// (utils/image.ts).
export default function imageLoader({ src, width }: { src: string; width: number }) {
  return resized(src, width) ?? src;
}
