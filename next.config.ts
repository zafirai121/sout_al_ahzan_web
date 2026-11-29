import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  images: {
    // Resized by Cloudflare Image Transformations (see src/utils/image.ts)
    loader: 'custom',
    loaderFile: './src/lib/cf-image-loader.ts',
  },
  // A type error stops the build (tsc is clean, and a full build with this on
  // was checked in an isolated copy): nothing broken reaches a deploy unseen
  typescript: {
    ignoreBuildErrors: false,
  },
  allowedDevOrigins: ['192.168.3.254', 'localhost'],
};

export default nextConfig;
