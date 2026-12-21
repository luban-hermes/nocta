import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  // Turbopack (Next 16) only traces the Prisma engines of the build machine's platform; ship both musl engines
  // explicitly (the Dockerfile then drops the one for the other CPU architecture)
  outputFileTracingIncludes: { "/api/agent/script": ["./agent/**/*"], "/api/health": ["./node_modules/.prisma/client/libquery_engine-linux-musl*.so.node"] },
  serverExternalPackages: ["@prisma/client", ".prisma/client", "undici", "fetch-socks", "socks", "ssh2"],
};

export default nextConfig;
