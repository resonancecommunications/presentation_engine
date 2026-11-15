import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Shared package ships TypeScript source.
  transpilePackages: ["@resonance/shared", "@resonance/ui"],
  // Native/WASM database drivers must not be bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg", "bonjour-service"],
  poweredByHeader: false,
};

export default nextConfig;
