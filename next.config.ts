import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  images: {
    // Nothing resized on request: our covers' small copy, or the image as
    // stored (see src/utils/image.ts)
    loader: 'custom',
    loaderFile: './src/lib/image-loader.ts',
  },
  // A type error stops the build (tsc is clean, and a full build with this on
  // was checked in an isolated copy): nothing broken reaches a deploy unseen
  typescript: {
    ignoreBuildErrors: false,
  },
  allowedDevOrigins: ['192.168.3.254', 'localhost'],
};

export default nextConfig;
