import type { NextConfig } from "next";

const backendApiUrl = process.env.BACKEND_API_URL?.trim().replace(/\/+$/, "");

const nextConfig: NextConfig = {
  async rewrites() {
    if (!backendApiUrl) return [];
    return {
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: `${backendApiUrl}/api/:path*`,
        },
      ],
    };
  },
};

export default nextConfig;
