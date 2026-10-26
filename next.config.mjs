/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.FINANCE_BUILD_DIR || ".next",
  outputFileTracingRoot: process.cwd()
};

export default nextConfig;
