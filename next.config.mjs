/** @type {import('next').NextConfig} */
const nextConfig = {
  // Which deployment this build is. Baked into both the pages and /api/version at build time, so a phone still
  // running an older deployment can tell it is out of date (lib/app-version.ts) and reload before a save fails.
  env: {
    NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "dev",
  },
  experimental: {
    serverActions: {
      // Default is 1mb, which rejects real plan/spec PDFs. Vercel's own
      // serverless function payload cap (4.5mb) is the real ceiling here.
      bodySizeLimit: "10mb",
    },
  },
};

export default nextConfig;
