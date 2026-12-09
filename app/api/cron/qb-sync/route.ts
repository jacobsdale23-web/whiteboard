import { NextResponse } from "next/server";
import { runQbSync } from "@/lib/qb-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Monday and Friday (vercel.json): the QuickBooks check for every company with a QuickBooks connection. Reads
// QuickBooks only; writes qb_jobs, qb_invoices, and quotes/invoice numbers on White Board jobs (certain matches only).
// Results are stored and shown on /qb-check.
//
// Vercel's cron sends "Authorization: Bearer <CRON_SECRET>" ONLY when an env var named exactly CRON_SECRET exists.
// CRON_SECRETE (the misspelled name in Vercel) is accepted for manual calls, but cron itself needs CRON_SECRET.
// Manual: ?dryRun=1 (read and report, write nothing), ?company=fwi (one company only).
export async function GET(req: Request) {
  const secrets = [process.env.CRON_SECRET, process.env.CRON_SECRETE].map((s) => (s || "").trim()).filter(Boolean);
  const auth = req.headers.get("authorization") || "";
  if (!secrets.length || !secrets.some((s) => auth === `Bearer ${s}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = new URL(req.url);
  try {
    const report = await runQbSync({ trigger: "cron", dryRun: url.searchParams.has("dryRun"), only: url.searchParams.get("company") });
    // A short summary only; the full report is on /qb-check.
    return NextResponse.json({
      id: report.id,
      dryRun: report.dryRun || undefined,
      companies: report.companies.map((c) => ({
        company: c.companyId,
        connected: c.connected,
        skipped: c.skipped,
        error: c.error,
        jobsRead: c.jobsRead,
        upserted: c.upserted,
        newQbJobs: c.newQbJobs?.length,
        quotesAttached: c.quotes?.attached.length,
        invoicesRecorded: c.invoices?.recorded.length,
      })),
    });
  } catch (e) {
    console.error("qb-sync failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
