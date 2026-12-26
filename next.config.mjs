/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  distDir: process.env.FINANCE_BUILD_DIR || ".next",
  outputFileTracingRoot: process.cwd(),
  async headers() {
    const protection = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" }
    ];
    if (process.env.VERCEL_ENV === "production") protection.push({ key:"Strict-Transport-Security", value:"max-age=31536000" });
    return [
      { source:"/:path*", headers:protection },
      { source:"/api/:path*", headers:[{key:"Cache-Control",value:"private, no-store"}] }
    ];
  }
};

export default nextConfig;
