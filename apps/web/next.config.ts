import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@tixflow/shared'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
