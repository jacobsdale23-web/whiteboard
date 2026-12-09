import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { companies, payApps, projectFiles, projectQuotes, projects, qbInvoices, qbJobs, qbSyncRuns, sovItems } from "@/lib/db/schema";
import { getConnection, qbApi, qbConfig, qbEstimatePdf, qbGraphql, qbQuery } from "@/lib/quickbooks";
import { uploadObject } from "@/lib/storage/s3";
import { compareJobs, parseJobName, IGNORED_QB_NUMBERS, type QbJobLite } from "@/lib/qb-compare";
import {
  biggestChanges,
  costOverIncome,
  isRecentJob,
  jobNumberOf,
  laborByCustomer,
  likelyQbJob,
  parsePnlByCustomer,
  planInvoiceRecord,
  planQuoteAttach,
  qbJobKey,
  type JobTotals,
  type QbEstimate,
  type QbInvoiceLite,
  type QbReport,
  type QbTimeActivity,
  type TotalsChange,
} from "@/lib/qb-sync-match";

// The twice-weekly QuickBooks check (Mon + Fri, app/api/cron/qb-sync), which replaced the Claude scheduled task that
// read QuickBooks' Projects page in Chrome. For every company with a QuickBooks connection it:
//   1. reads every job with its income, cost and hours, and refreshes qb_jobs (QuickBooks' own figures, kept apart from
//      White Board's pay apps, receipts and expenses, which are never touched);
//   2. compares job numbers with White Board;
//   3. attaches quotes to their jobs (certain matches only) and records the invoices against them.
// QuickBooks is only READ here: nothing is ever created, changed or sent there. Each company is read from its own
// QuickBooks file and compared only with its own White Board jobs (O&M reuses Feliciana's job numbers).

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const num = (v: unknown) => Number(v) || 0;

export type JobRow = JobTotals & { expense: number; prevIncome: number | null; prevCost: number | null; isProject: boolean | null };

export type CompanyReport = {
  companyId: string;
  companyName: string;
  connected: boolean;
  skipped?: string;
  error?: string;
  warnings: string[];
  qbCompanyName?: string | null;
  jobsRead?: number;
  totals?: { income: number; cost: number };
  upserted?: number;
  firstRun?: boolean; // no earlier API run: changes are measured against the last Projects-page scrape
  newQbJobs?: { number: string; name: string; customer: string | null; start: string | null; recent: boolean }[];
  ignoredQbNumbers?: string[];
  nameDiffs?: { number: string; wb: string; qb: string }[];
  wbNotInQb?: { id: string; number: string; name: string; status: string }[];
  wbNoNumber?: { id: string; name: string; status: string; customer: string | null; maybe: string | null }[];
  costOverIncome?: { number: string; name: string; income: number; cost: number }[];
  changes?: TotalsChange[];
  jobs?: JobRow[];
  quotes?: {
    error?: string;
    read: number;
    attached: { number: string; total: number; job: string; why: string; pdf: boolean }[];
    suggestions: { number: string; total: number; customer: string; date: string | null; scope: string; jobs: string[] }[];
    statusUpdates: { number: string; from: string; to: string }[];
    totalChanged: { number: string; was: number; now: number }[];
    notListed: number;
  };
  invoices?: {
    error?: string;
    imported: number;
    recorded: { quote: string; job: string; invoice: string; date: string; amount: number; why: string }[];
    suggestions: { quote: string; total: number; job: string; invoices: string[] }[];
    doneNotInvoiced: { quote: string; total: number; job: string; status: string }[];
    stillOpen: number;
  };
};

export type SyncReport = { ranAt: string; dryRun: boolean; companies: CompanyReport[] };

// ---------- QuickBooks reads ----------

type QbCustomer = { Id: string; DisplayName: string; Active?: boolean; Job?: boolean; IsProject?: boolean; ParentRef?: { value: string; name?: string } };

async function paged<T>(companyId: string, base: string, entity: string, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let start = 1; start < 100000; start += size) {
    const page = await qbQuery<T>(companyId, `${base} startposition ${start} maxresults ${size}`, entity);
    out.push(...page);
    if (page.length < size) break;
  }
  return out;
}

const allCustomers = (companyId: string) => paged<QbCustomer>(companyId, "select * from Customer where Active in (true, false)", "Customer");

// Status and dates come from the Projects API (the same ones the Projects page shows). Best effort: when it can't be
// read, the status and dates already in qb_jobs are kept.
const PROJECTS_QUERY = `query Projects($first: PositiveInt!, $after: String, $filter: ProjectManagement_ProjectFilter!, $orderBy: [ProjectManagement_OrderBy!]) {
  projectManagementProjects(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
    edges { node { id name status startDate dueDate completedDate } }
    pageInfo { hasNextPage endCursor }
  }
}`;
type ProjectNode = { id: string; name: string; status?: string; startDate?: string; dueDate?: string; completedDate?: string };
const STATUS: Record<string, string> = { OPEN: "Not started", NOT_STARTED: "Not started", IN_PROGRESS: "In progress", COMPLETED: "Completed", COMPLETE: "Completed", CANCELED: "Canceled", CANCELLED: "Canceled" };

async function projectStatuses(companyId: string, realmId: string): Promise<Map<string, { status: string | null; start: string | null; end: string | null }>> {
  const out = new Map<string, { status: string | null; start: string | null; end: string | null }>();
  let after: string | null = null;
  for (let i = 0; i < 50; i++) {
    const res: { data: { projectManagementProjects?: { edges?: { node: ProjectNode }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string } } } } = await qbGraphql(companyId, "list projects", PROJECTS_QUERY, {
      first: 100,
      ...(after ? { after } : {}),
      filter: {},
      orderBy: ["DUE_DATE_DESC"],
    });
    const conn = res.data.projectManagementProjects;
    for (const { node } of conn?.edges || []) {
      const day = (d?: string) => (d ? d.slice(0, 10) : null);
      out.set(node.name.trim(), { status: node.status ? STATUS[node.status] || node.status : null, start: day(node.startDate), end: day(node.completedDate || node.dueDate) });
    }
    if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

// ---------- one company ----------

async function syncCompany(companyId: string, companyName: string, dryRun: boolean, firstRun: boolean): Promise<CompanyReport> {
  const r: CompanyReport = { companyId, companyName, connected: true, warnings: [], firstRun };
  const conn = await getConnection(companyId);
  if (!conn) return { ...r, connected: false, skipped: "QuickBooks isn't connected for this company." };
  r.qbCompanyName = conn.companyName;
  const yy = today().slice(2, 4);

  // 1. Jobs with income, cost and hours.
  const customers = await allCustomers(companyId);
  const byId = new Map(customers.map((c) => [c.Id, c]));
  const pnl = parsePnlByCustomer(
    await qbApi<QbReport>(companyId, "GET", `/reports/ProfitAndLoss?start_date=2015-01-01&end_date=${today()}&accounting_method=Accrual&summarize_column_by=Customers`)
  );
  // Hours only (the Projects page's time column). Cost is NOT hours x rate: checked 12/9/26 against the Projects page,
  // Feliciana's job cost there equals the expenses (incl. payroll) posted to the job, 105 of 105 unchanged jobs to the
  // dollar, and it has no hourly cost rates set. Adding rate-based labor would double-count payroll if rates were set.
  // Feliciana only keeps this year's jobs, so its time is read from the start of last year.
  const since = companyId === "fwi" ? `${Number(today().slice(0, 4)) - 1}-01-01` : "2015-01-01";
  const activities = await paged<QbTimeActivity>(companyId, `select * from TimeActivity where TxnDate >= '${since}'`, "TimeActivity");
  const labor = laborByCustomer(activities, new Map());
  let statuses = new Map<string, { status: string | null; start: string | null; end: string | null }>();
  try {
    statuses = await projectStatuses(companyId, conn.realmId);
  } catch (e) {
    r.warnings.push(`Couldn't read project statuses and dates from QuickBooks' Projects API (${msg(e)}); the ones already stored were kept.`);
  }

  const prevRows = await db.select().from(qbJobs).where(eq(qbJobs.companyId, companyId));
  const prev = new Map(prevRows.map((p) => [p.projectNumber, { income: num(p.income), cost: num(p.cost) }]));

  const rows: (JobRow & { start: string | null; end: string | null })[] = [];
  const seen = new Set<string>();
  for (const c of customers) {
    if (!c.Job && !c.IsProject) continue; // top-level customers aren't jobs
    const k = qbJobKey(companyId, c.DisplayName || "", yy);
    if (!k || seen.has(k.key)) continue;
    // Other companies keep unnumbered jobs, but only real Projects (not every sub-customer).
    if (companyId !== "fwi" && !parseJobName(c.DisplayName) && c.IsProject !== true) continue;
    seen.add(k.key);
    const p = pnl.get(c.Id) || { income: 0, expense: 0 };
    const l = labor.get(c.Id) || { hours: 0, labor: 0, unratedHours: 0 };
    const st = statuses.get(c.DisplayName.trim());
    const was = prev.get(k.key);
    rows.push({
      number: k.key,
      name: k.name,
      customer: c.ParentRef?.name || (c.ParentRef ? byId.get(c.ParentRef.value)?.DisplayName || null : null),
      status: st?.status ?? (c.Active === false ? "Inactive" : null),
      start: st?.start ?? null,
      end: st?.end ?? null,
      income: p.income,
      expense: p.expense,
      cost: p.expense,
      hours: l.hours || null,
      prevIncome: was ? was.income : null,
      prevCost: was ? was.cost : null,
      isProject: typeof c.IsProject === "boolean" ? c.IsProject : null,
    });
  }
  rows.sort((a, b) => a.number.localeCompare(b.number));
  r.jobsRead = rows.length;
  r.totals = { income: Math.round(rows.reduce((s, j) => s + j.income, 0) * 100) / 100, cost: Math.round(rows.reduce((s, j) => s + j.cost, 0) * 100) / 100 };
  r.jobs = rows;
  r.changes = biggestChanges(prev, rows);
  r.costOverIncome = costOverIncome(rows).map((j) => ({ number: j.number, name: j.name, income: j.income, cost: j.cost }));

  if (!dryRun) {
    // Only qb_jobs. Status and dates fall back to what is stored when QuickBooks didn't give them.
    const now = new Date();
    for (let i = 0; i < rows.length; i += 200) {
      await db
        .insert(qbJobs)
        .values(rows.slice(i, i + 200).map((j) => ({ companyId, projectNumber: j.number, name: j.name, customer: j.customer, status: j.status, startDate: j.start, endDate: j.end, income: String(j.income), cost: String(j.cost), hours: j.hours == null ? null : String(j.hours), syncedAt: now })))
        .onConflictDoUpdate({
          target: [qbJobs.companyId, qbJobs.projectNumber],
          set: {
            name: sql`excluded.name`,
            customer: sql`excluded.customer`,
            status: sql`coalesce(excluded.status, ${qbJobs.status})`,
            startDate: sql`coalesce(excluded.start_date, ${qbJobs.startDate})`,
            endDate: sql`coalesce(excluded.end_date, ${qbJobs.endDate})`,
            income: sql`excluded.income`,
            cost: sql`excluded.cost`,
            hours: sql`excluded.hours`,
            syncedAt: sql`excluded.synced_at`,
          },
        });
    }
    r.upserted = rows.length;
  }

  // 2. Compare job numbers with White Board.
  const wb = await db.select().from(projects).where(eq(projects.companyId, companyId));
  const qbLite: QbJobLite[] = customers.flatMap((c) => {
    const parsed = c.Job || c.IsProject ? parseJobName(c.DisplayName || "") : null;
    return parsed ? [{ id: c.Id, number: parsed.number, name: parsed.name, parent: c.ParentRef?.name ?? null, active: c.Active !== false, isProject: typeof c.IsProject === "boolean" ? c.IsProject : null }] : [];
  });
  const check = compareJobs(
    wb.map((p) => ({ id: p.id, name: p.name, projectNumber: p.projectNumber, status: p.status, jobKind: p.jobKind, customer: p.customer })),
    qbLite,
    yy
  );
  const startOf = new Map(rows.map((j) => [j.number, j.start]));
  const wbNumbers = wb.map((p) => p.projectNumber);
  r.newQbJobs = check.qbOnly
    .map((j) => ({ number: j.number, name: j.name, customer: j.parent, start: startOf.get(j.number) ?? null }))
    .map((j) => ({ ...j, recent: isRecentJob(j, today(), wbNumbers) }))
    .sort((a, b) => Number(b.recent) - Number(a.recent) || b.number.localeCompare(a.number));
  r.ignoredQbNumbers = companyId === "fwi" ? [...IGNORED_QB_NUMBERS].filter((n) => qbLite.some((j) => j.number === n)) : [];
  // O&M words the same jobs differently from Feliciana, so a name difference there is normal and not reported.
  r.nameDiffs = companyId === "fwi" ? check.nameDiffs.map((d) => ({ number: d.qb.number, wb: d.wb.name, qb: d.qb.name })) : [];
  r.wbNotInQb = check.wbNotInQb.map((p) => ({ id: p.id, number: p.projectNumber || "", name: p.name, status: p.status }));
  r.wbNoNumber = check.wbNoNumber.map((p) => ({ id: p.id, name: p.name, status: p.status, customer: p.customer, maybe: (() => { const m = likelyQbJob(p, check.qbOnly); return m ? `${m.number} - ${m.name}` : null; })() }));

  // 3. Quotes, then invoices. Each is best effort: a failure is reported, the rest of the run still counts.
  const label = (p: { projectNumber: string | null; name: string }) => `${p.projectNumber || "no number"} ${p.name}`;
  try {
    r.quotes = await syncQuotes(companyId, byId, wb, dryRun, label);
  } catch (e) {
    r.quotes = { error: msg(e), read: 0, attached: [], suggestions: [], statusUpdates: [], totalChanged: [], notListed: 0 };
  }
  try {
    r.invoices = await syncInvoices(companyId, byId, dryRun);
  } catch (e) {
    r.invoices = { error: msg(e), imported: 0, recorded: [], suggestions: [], doneNotInvoiced: [], stillOpen: 0 };
  }
  return r;
}

type WbProject = typeof projects.$inferSelect;
type QbLine = { Description?: string; Amount?: number; DetailType?: string; SalesItemLineDetail?: { Qty?: number; ItemRef?: { name?: string } } };
const appBase = () => (process.env.QB_ENV === "sandbox" ? "https://app.sandbox.qbo.intuit.com" : "https://qbo.intuit.com");
const customerName = (byId: Map<string, QbCustomer>, ref?: { value?: string; name?: string }) => (ref?.value && byId.get(ref.value)?.DisplayName) || ref?.name || "";

async function syncQuotes(companyId: string, byId: Map<string, QbCustomer>, wb: WbProject[], dryRun: boolean, label: (p: { projectNumber: string | null; name: string }) => string): Promise<NonNullable<CompanyReport["quotes"]>> {
  type QbEst = { Id: string; DocNumber?: string; TxnDate?: string; TotalAmt?: number; ExpirationDate?: string; TxnStatus?: string; CustomerRef?: { value?: string; name?: string }; Line?: QbLine[] };
  const raw = await paged<QbEst>(companyId, `select * from Estimate where TxnDate >= '${daysAgo(180)}'`, "Estimate");
  const estimates: QbEstimate[] = raw.map((e) => ({
    id: e.Id,
    number: String(e.DocNumber ?? "").trim(),
    date: e.TxnDate || null,
    total: num(e.TotalAmt),
    expires: e.ExpirationDate || null,
    status: e.TxnStatus || "Pending",
    customer: customerName(byId, e.CustomerRef),
    link: `${appBase()}/app/estimate?txnId=${e.Id}`,
    lines: (e.Line || [])
      .filter((l) => l.DetailType !== "SubTotalLineDetail" && (l.Description || l.Amount))
      .map((l) => ({ description: String(l.Description || l.SalesItemLineDetail?.ItemRef?.name || "").trim(), qty: num(l.SalesItemLineDetail?.Qty) || 1, amount: num(l.Amount) })),
  }));

  const ids = wb.map((p) => p.id);
  const counts = async (table: typeof sovItems | typeof payApps) => {
    const rows = ids.length ? await db.select({ projectId: table.projectId, n: sql<number>`count(*)::int` }).from(table).groupBy(table.projectId) : [];
    return new Map(rows.map((x) => [x.projectId, x.n]));
  };
  const [sov, apps] = await Promise.all([counts(sovItems), counts(payApps)]);
  const jobs = wb.map((p) => ({ id: p.id, projectNumber: p.projectNumber, name: p.name, customer: p.customer, status: p.status, billingType: p.billingType, value: p.value == null ? null : num(p.value), sov: sov.get(p.id) || 0, apps: apps.get(p.id) || 0 }));
  const attached = (
    await db.select({ id: projectQuotes.id, projectId: projectQuotes.projectId, number: projectQuotes.number, total: projectQuotes.total, status: projectQuotes.status }).from(projectQuotes).innerJoin(projects, eq(projects.id, projectQuotes.projectId)).where(eq(projects.companyId, companyId))
  ).map((q) => ({ ...q, total: num(q.total) }));

  const plan = planQuoteAttach(estimates, jobs, attached, today());
  const out: NonNullable<CompanyReport["quotes"]> = { read: estimates.length, attached: [], suggestions: [], statusUpdates: [], totalChanged: plan.changed, notListed: plan.notListed };

  for (const { e, p, why } of plan.attach) {
    let fileId: string | null = null;
    if (!dryRun) {
      try {
        const pdf = await qbEstimatePdf(companyId, e.id);
        fileId = randomUUID();
        const filename = `Estimate_${e.number}_${e.customer.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 40)}.pdf`;
        const key = `projects/${p.id}/${fileId}-${filename}`;
        await uploadObject(key, pdf, "application/pdf");
        await db.insert(projectFiles).values({ id: fileId, projectId: p.id, kind: "Quote", filename, storageKey: key, fileSize: String(pdf.length) });
      } catch {
        fileId = null; // attach the quote without its PDF
      }
      await db.insert(projectQuotes).values({ id: randomUUID(), projectId: p.id, number: e.number, quoteDate: e.date, customer: e.customer, total: String(e.total), status: e.status, expires: e.expires, qbLink: e.link, lines: e.lines, fileId });
    }
    out.attached.push({ number: e.number, total: e.total, job: label(p), why, pdf: !!fileId });
  }
  for (const s of plan.suggestions) out.suggestions.push({ number: s.e.number, total: s.e.total, customer: s.e.customer, date: s.e.date, scope: (s.e.lines[0]?.description || "").slice(0, 110), jobs: s.jobs.map(label) });
  for (const u of plan.refresh) {
    if (!dryRun) await db.update(projectQuotes).set({ status: u.to }).where(eq(projectQuotes.id, u.quoteId));
    out.statusUpdates.push({ number: u.number, from: u.from, to: u.to });
  }
  return out;
}

async function syncInvoices(companyId: string, byId: Map<string, QbCustomer>, dryRun: boolean): Promise<NonNullable<CompanyReport["invoices"]>> {
  type QbInv = { Id: string; DocNumber?: string; TxnDate?: string; TotalAmt?: number; Balance?: number; CustomerRef?: { value?: string; name?: string }; PrivateMemo?: string; Line?: QbLine[] };
  const raw = await paged<QbInv>(companyId, `select * from Invoice where TxnDate >= '${daysAgo(150)}'`, "Invoice");
  const invoices: (QbInvoiceLite & { link: string })[] = raw
    .map((i) => ({
      id: i.Id,
      no: String(i.DocNumber ?? "").trim(),
      date: i.TxnDate || "",
      amount: num(i.TotalAmt),
      balance: num(i.Balance),
      customer: customerName(byId, i.CustomerRef),
      text: [i.PrivateMemo, ...(i.Line || []).map((l) => l.Description)].filter(Boolean).join(" "),
      link: `${appBase()}/app/invoice?txnId=${i.Id}`,
    }))
    .filter((i) => i.no);

  if (!dryRun) {
    // One row per invoice number (QuickBooks allows duplicates; the last read wins, as the old script's upsert did).
    const byNo = new Map(invoices.map((i) => [i.no, i]));
    const all = [...byNo.values()];
    const now = new Date();
    for (let k = 0; k < all.length; k += 200) {
      await db
        .insert(qbInvoices)
        .values(all.slice(k, k + 200).map((i) => ({ companyId, invoiceNo: i.no, projectNumber: jobNumberOf(i.customer), customer: i.customer, txnDate: i.date || null, amount: String(i.amount), balance: String(i.balance), memo: i.text.replace(/\s+/g, " ").trim().slice(0, 400) || null, link: i.link, syncedAt: now })))
        .onConflictDoUpdate({
          target: [qbInvoices.companyId, qbInvoices.invoiceNo],
          set: { projectNumber: sql`excluded.project_number`, customer: sql`excluded.customer`, txnDate: sql`excluded.txn_date`, amount: sql`excluded.amount`, balance: sql`excluded.balance`, memo: sql`excluded.memo`, link: sql`excluded.link`, syncedAt: sql`excluded.synced_at` },
        });
    }
  }

  const quotes = (
    await db
      .select({ id: projectQuotes.id, number: projectQuotes.number, total: projectQuotes.total, quoteDate: projectQuotes.quoteDate, customer: projectQuotes.customer, billedInvoiceNo: projectQuotes.billedInvoiceNo, projectNumber: projects.projectNumber, name: projects.name, status: projects.status })
      .from(projectQuotes)
      .innerJoin(projects, eq(projects.id, projectQuotes.projectId))
      .where(eq(projects.companyId, companyId))
  ).map((q) => ({ ...q, total: num(q.total) }));
  const plan = planInvoiceRecord(invoices, quotes);
  const job = (q: { projectNumber: string | null; name: string }) => `${q.projectNumber || "no number"} ${q.name}`;
  if (!dryRun) {
    for (const { q, i } of plan.recorded) {
      await db
        .update(projectQuotes)
        .set({ billedInvoiceNo: i.no, billedDate: i.date, billedAmount: String(i.amount), billedBy: "White Board (from QuickBooks)" })
        .where(and(eq(projectQuotes.id, q.id), isNull(projectQuotes.billedInvoiceNo)));
    }
  }
  return {
    imported: dryRun ? 0 : invoices.length,
    recorded: plan.recorded.map(({ q, i, why }) => ({ quote: q.number, job: job(q), invoice: i.no, date: i.date, amount: i.amount, why })),
    suggestions: plan.suggestions.map(({ q, cands }) => ({ quote: q.number, total: q.total, job: job(q), invoices: cands.map((c) => `#${c.no} ${c.date} [${c.customer}]`) })),
    doneNotInvoiced: plan.doneNotInvoiced.map((q) => ({ quote: q.number, total: q.total, job: job(q), status: q.status })),
    stillOpen: plan.stillOpen,
  };
}

// ---------- runs ----------

async function ensureRunsTable() {
  await db.execute(sql`create table if not exists qb_sync_runs (
    id text primary key, started_at timestamp not null default now(), finished_at timestamp,
    trigger text not null, dry_run boolean not null default false, ok boolean not null default false, report jsonb)`);
}

export async function runQbSync(opts: { trigger: "cron" | "manual"; dryRun?: boolean; only?: string | null }): Promise<SyncReport & { id: string }> {
  await ensureRunsTable();
  const id = randomUUID();
  const dryRun = !!opts.dryRun;
  await db.insert(qbSyncRuns).values({ id, trigger: opts.trigger, dryRun });
  const report: SyncReport = { ranAt: new Date().toISOString(), dryRun, companies: [] };
  const firstRun = !(await db.select({ id: qbSyncRuns.id }).from(qbSyncRuns).where(and(eq(qbSyncRuns.ok, true), eq(qbSyncRuns.dryRun, false))).limit(1)).length;

  const list = (await db.select().from(companies).orderBy(asc(companies.sortOrder))).filter((c) => !opts.only || c.id === opts.only);
  for (const c of list) {
    if (!qbConfig().configured) {
      report.companies.push({ companyId: c.id, companyName: c.name, connected: false, warnings: [], skipped: "QuickBooks isn't set up for White Board." });
      continue;
    }
    try {
      report.companies.push(await syncCompany(c.id, c.name, dryRun, firstRun));
    } catch (e) {
      report.companies.push({ companyId: c.id, companyName: c.name, connected: true, warnings: [], error: msg(e) });
    }
  }
  const ok = report.companies.some((c) => c.connected) && report.companies.every((c) => !c.error);
  await db.update(qbSyncRuns).set({ finishedAt: new Date(), ok, report }).where(eq(qbSyncRuns.id, id));
  return { ...report, id };
}

export async function latestQbSyncRuns(limit = 5) {
  try {
    return await db.select().from(qbSyncRuns).orderBy(desc(qbSyncRuns.startedAt)).limit(limit);
  } catch {
    return []; // table not made yet (no run so far)
  }
}
