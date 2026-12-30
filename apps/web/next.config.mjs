/** @type {import('next').NextConfig} */
const isNativeBuild = process.env.BUILD_TARGET === 'NATIVE';

const nextConfig = {
  poweredByHeader: false,
  webpack: (config) => {
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      canvas: false,
    };
    return config;
  },
  ...(isNativeBuild
    ? { output: 'export', trailingSlash: true, images: { unoptimized: true } }
    : {
        images: { unoptimized: true },
        async rewrites() {
          const internalApi = (process.env.INTERNAL_API_ORIGIN || 'http://127.0.0.1:8100').replace(/\/+$/, '');
          return [
            {
              source: '/api/:path*',
              destination: `${internalApi}/api/:path*`,
            },
          ];
        },
      }),
};

export default nextConfig;
