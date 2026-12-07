/** @type {import('next').NextConfig} */
const API = process.env.API_URL ?? 'http://localhost:4000';

export default {
  output: 'standalone',
  // the /api proxy waits up to 10 minutes (default 30 s) so big uploads and long reports never fail with a bare 500
  experimental: { proxyTimeout: 600_000, middlewareClientMaxBodySize: '50mb' },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/:path*` }];
  },
};
