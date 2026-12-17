const path = require('path');

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  /*
    Lets us import the translation resources shared with the Expo app
    (../lib/translations.ts) via the @shared alias. That module is deliberately
    dependency-free — see the comment at the top of it — so nothing needs to
    resolve out of the repo root, which Vercel does not install.
  */
  experimental: {
    externalDir: true,
  },
  images: {
    // Resized copies are kept for a month: photo URLs are unique per upload,
    // so a cached copy never goes stale, and re-optimizing costs time and quota.
    minimumCacheTTL: 2678400,
    formats: ['image/webp'],
    // Kept short on purpose — every extra width is another copy to generate.
    // SmartImage.tsx (OPTIMIZER_WIDTHS) must list the same values.
    deviceSizes: [640, 828, 1280, 1920],
    imageSizes: [64, 128, 256, 384],
    remotePatterns: [
      { protocol: 'https', hostname: 'images.pexels.com' },
      { protocol: 'https', hostname: '*.supabase.co' },
    ],
  },
  webpack: (config) => {
    config.resolve.alias['@shared'] = path.join(__dirname, '..');
    return config;
  },
};

module.exports = nextConfig;
