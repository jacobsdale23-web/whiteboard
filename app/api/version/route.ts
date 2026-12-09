import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// The deployment now serving White Board (baked in at build time, see next.config.mjs). VersionWatcher compares it
// with the build a page was loaded from. Public on purpose (proxy.ts) so the sign-in page can check too.
export function GET() {
  return NextResponse.json({ build: process.env.NEXT_PUBLIC_BUILD_ID || "dev" }, { headers: { "Cache-Control": "no-store" } });
}
