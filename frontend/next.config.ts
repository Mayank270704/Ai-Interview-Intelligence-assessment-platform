import type { NextConfig } from "next";

import { securityHeaders } from "./src/security-headers";

// The same default as src/services/api/client.ts, so the policy allows the API
// the pages will actually call.
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Pin the build root to this app. Without it Next walks up past the repo and
  // can infer a workspace root from an unrelated lockfile outside the project.
  turbopack: { root: __dirname },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({ apiUrl, isDev: process.env.NODE_ENV === "development" }),
      },
    ];
  },
};

export default nextConfig;
