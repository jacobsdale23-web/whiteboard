// Pure logic for the twice-weekly QuickBooks check (app/api/cron/qb-sync): reading QuickBooks' report shapes, matching
// QuickBooks quotes and invoices to White Board jobs, and picking out what the office should look at. No database or
// QuickBooks calls here, so it can be tested on its own (tests/qb-sync-match.test.ts).
//
// The matching rules are ported from the scripts the old Claude scheduled task ran (scripts/attach-qb-quotes.mjs and
// scripts/record-qb-invoices.mjs): only CERTAIN matches are acted on; anything less is a suggestion for a person.

// ---------- shared helpers ----------

// Customer names compared loosely: case, punctuation and Inc/LLC/Co don't matter.
export const normName = (s: string | null | undefined) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(llc|inc|co|corp|corporation|company|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// "26095 - Good Day Meter Loop" -> "26095". Also lettered numbers like 26TRAIN. Anything else -> null.
export const jobNumberOf = (customer: string | null | undefined) => String(customer || "").match(/^\s*(\d{2}[0-9A-Za-z]{3,})\s*-/)?.[1] || null;

const cents = (a: number, b: number) => Math.abs(a - b) < 0.01;
const daysAgo = (today: string, n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

// ---------- QuickBooks report parsing ----------

type ReportCol = { ColTitle?: string; ColType?: string; MetaData?: { Name?: string; Value?: string }[] };
type ReportRow = { type?: string; group?: string; Rows?: { Row?: ReportRow[] }; Summary?: { ColData?: { value?: string }[] }; ColData?: { value?: string }[] };
export type QbReport = { Columns?: { Column?: ReportCol[] }; Rows?: { Row?: ReportRow[] } };

export type PnlTotals = { income: number; expense: number };

// The Profit and Loss report summarized by customer (summarize_column_by=Customers). Each customer/job is a column,
// identified by its customer id in the column's ColKey. Income = the Income section; expense = cost of goods sold +
// expenses + other expenses posted to that customer/job (bills, checks, card charges). Labor from timesheets is NOT in
// here: QuickBooks' Projects page adds that from hourly cost rates (see laborByCustomer).
export function parsePnlByCustomer(report: QbReport): Map<string, PnlTotals> {
  const cols = report.Columns?.Column || [];
  const keyAt: (string | null)[] = cols.map((c, i) => {
    if (i === 0) return null; // the account-name column
    const k = (c.MetaData || []).find((m) => m.Name === "ColKey")?.Value || "";
    return /^\d+$/.test(k) ? k : null; // skips "total" and other summary columns
  });
  const out = new Map<string, PnlTotals>();
  const add = (group: string, data: { value?: string }[]) => {
    const field = group === "Income" ? "income" : ["COGS", "Expenses", "OtherExpenses"].includes(group) ? "expense" : null;
    if (!field) return;
    data.forEach((d, i) => {
      const k = keyAt[i];
      if (!k) return;
      const v = Number(String(d.value || "").replace(/,/g, "")) || 0;
      const t = out.get(k) || { income: 0, expense: 0 };
      t[field] += v;
      out.set(k, t);
    });
  };
  for (const row of report.Rows?.Row || []) {
    if (row.group && row.Summary?.ColData) add(row.group, row.Summary.ColData);
  }
  for (const t of out.values()) {
    t.income = Math.round(t.income * 100) / 100;
    t.expense = Math.round(t.expense * 100) / 100;
  }
  return out;
}

export type QbTimeActivity = {
  CustomerRef?: { value?: string };
  EmployeeRef?: { value?: string };
  VendorRef?: { value?: string };
  Hours?: number;
  Minutes?: number;
  BreakHours?: number;
  BreakMinutes?: number;
  StartTime?: string;
  EndTime?: string;
  CostRate?: number;
};

export function activityHours(t: QbTimeActivity): number {
  if (t.Hours != null || t.Minutes != null) return (Number(t.Hours) || 0) + (Number(t.Minutes) || 0) / 60;
  if (t.StartTime && t.EndTime) {
    const span = (Date.parse(t.EndTime) - Date.parse(t.StartTime)) / 3600000;
    const brk = (Number(t.BreakHours) || 0) + (Number(t.BreakMinutes) || 0) / 60;
    return Math.max(0, span - brk);
  }
  return 0;
}

export type Labor = { hours: number; labor: number; unratedHours: number };

// Hours and labor cost per customer/job from timesheets: hours x the hourly cost rate (the rate on the time entry, else
// the employee's or vendor's cost rate). Hours with no rate anywhere are counted in unratedHours (they cost $0, as on
// QuickBooks' Projects page).
export function laborByCustomer(activities: QbTimeActivity[], workerRates: Map<string, number>): Map<string, Labor> {
  const out = new Map<string, Labor>();
  for (const t of activities) {
    const cust = t.CustomerRef?.value;
    if (!cust) continue;
    const h = activityHours(t);
    const worker = t.EmployeeRef?.value ? `e${t.EmployeeRef.value}` : t.VendorRef?.value ? `v${t.VendorRef.value}` : "";
    const rate = Number(t.CostRate) || workerRates.get(worker) || 0;
    const l = out.get(cust) || { hours: 0, labor: 0, unratedHours: 0 };
    l.hours += h;
    l.labor += h * rate;
    if (!rate) l.unratedHours += h;
    out.set(cust, l);
  }
  for (const l of out.values()) {
    l.hours = Math.round(l.hours * 100) / 100;
    l.labor = Math.round(l.labor * 100) / 100;
    l.unratedHours = Math.round(l.unratedHours * 100) / 100;
  }
  return out;
}

// ---------- which QuickBooks jobs go into qb_jobs ----------

// Feliciana keeps this year's numbered jobs (26108, 26TRAIN, 26000 shop). The other companies keep every job,
// any year, and a job with no number is keyed by its full name (O&M's parish accounts).
export function qbJobKey(companyId: string, displayName: string, yy: string): { key: string; name: string } | null {
  const m = /^(\d{5}|\d{2}[A-Za-z]{3,10})\s*-\s*(.*)$/.exec(displayName.trim());
  if (companyId === "fwi") {
    if (!m || !m[1].startsWith(yy)) return null;
    return { key: m[1], name: m[2].trim() || m[1] };
  }
  if (m) return { key: m[1], name: m[2].trim() || m[1] };
  const name = displayName.trim();
  return name ? { key: name, name } : null;
}

export type JobTotals = { number: string; name: string; customer: string | null; status: string | null; income: number; cost: number; hours: number | null };
export type TotalsChange = { number: string; name: string; incomeWas: number; incomeNow: number; costWas: number; costNow: number; delta: number };

// The biggest moves in income or cost since the last sync, largest first. Jobs new to qb_jobs are not "changes".
export function biggestChanges(prev: Map<string, { income: number; cost: number }>, next: JobTotals[], limit = 10, min = 1): TotalsChange[] {
  const out: TotalsChange[] = [];
  for (const j of next) {
    const p = prev.get(j.number);
    if (!p) continue;
    const delta = Math.max(Math.abs(j.income - p.income), Math.abs(j.cost - p.cost));
    if (delta >= min) out.push({ number: j.number, name: j.name, incomeWas: p.income, incomeNow: j.income, costWas: p.cost, costNow: j.cost, delta: Math.round(delta * 100) / 100 });
  }
  return out.sort((a, b) => b.delta - a.delta).slice(0, limit);
}

export const costOverIncome = (jobs: JobTotals[]) => jobs.filter((j) => j.cost > j.income + 0.005).sort((a, b) => b.cost - b.income - (a.cost - a.income));

// A QuickBooks job White Board doesn't have is "recent" (the field may be clocking into it now) when it started in the
// last 30 days, or has no start date and a number above every number White Board has.
export function isRecentJob(job: { number: string; start: string | null }, today: string, wbNumbers: (string | null)[]): boolean {
  if (job.start) return job.start >= daysAgo(today, 30);
  if (!/^\d{5}$/.test(job.number)) return false;
  const max = Math.max(0, ...wbNumbers.filter((n): n is string => !!n && /^\d{5}$/.test(n)).map(Number));
  return Number(job.number) > max;
}

// For an open White Board job with no number: the QuickBooks job (not yet in White Board) it most likely is, by words in
// common. Only a hint for a person.
const STOP = new Set(["the", "of", "and", "at", "st", "dr", "rd", "ln", "la", "in", "for", "a"]);
const toks = (s: string | null | undefined) => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w)));
function overlap(a: string | null | undefined, b: string | null | undefined) {
  const A = toks(a);
  const B = toks(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}
export function likelyQbJob<J extends { name: string; parent: string | null }>(wb: { name: string; customer: string | null }, qbOnly: J[]): J | null {
  const best = qbOnly
    .map((j) => ({ j, s: overlap(wb.name, j.name) + overlap(wb.customer, j.parent) * 0.5 }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s)[0];
  return best?.j || null;
}

// ---------- quotes (estimates) ----------

export type QbEstimate = {
  id: string;
  number: string;
  date: string | null;
  total: number;
  expires: string | null;
  status: string; // QuickBooks: Pending | Accepted | Closed | Rejected
  customer: string; // the customer/job's display name, e.g. "26090 - Good Day Meter Loop"
  link: string | null;
  lines: { description: string; qty: number; amount: number }[];
};
export type WbJobForQuotes = { id: string; projectNumber: string | null; name: string; customer: string | null; status: string; billingType: string; value: number | null; sov: number; apps: number };
export type AttachedQuote = { id: string; projectId: string; number: string; total: number; status: string };

export type QuotePlan = {
  attach: { e: QbEstimate; p: WbJobForQuotes; why: string }[];
  suggestions: { e: QbEstimate; jobs: WbJobForQuotes[] }[];
  refresh: { quoteId: string; number: string; from: string; to: string }[];
  changed: { number: string; was: number; now: number }[];
  notListed: number;
};

// Which quotes to attach to which White Board jobs. Attached only when CERTAIN: the quote's customer is a QuickBooks job
// "NNNNN - ..." and White Board has that number (and it isn't a T&M job). A job whose value equals the quote, or a
// customer-name match alone, is only ever a suggestion. Quotes already attached only get their status refreshed; a
// changed total is reported, never overwritten.
export function planQuoteAttach(estimates: QbEstimate[], projects: WbJobForQuotes[], attached: AttachedQuote[], today: string, opts: { days?: number; suggestDays?: number } = {}): QuotePlan {
  const days = opts.days ?? 120;
  const suggestDays = opts.suggestDays ?? 45;
  const attachedByNumber = new Map(attached.map((q) => [q.number, q]));
  const hasQuote = new Set(attached.map((q) => q.projectId));
  const cutoff = daysAgo(today, days);
  const suggestCutoff = daysAgo(today, suggestDays);
  const plan: QuotePlan = { attach: [], suggestions: [], refresh: [], changed: [], notListed: 0 };

  for (const e of estimates) {
    const have = attachedByNumber.get(e.number);
    if (!have) continue;
    if (have.status !== e.status) plan.refresh.push({ quoteId: have.id, number: e.number, from: have.status, to: e.status });
    if (!cents(have.total, e.total)) plan.changed.push({ number: e.number, was: have.total, now: e.total });
  }

  // Small, still-open jobs billed from a quote: not T&M, no schedule of values or pay apps, not canceled/billed.
  const eligible = projects.filter((p) => p.billingType !== "tm" && !p.sov && !p.apps && !["canceled", "billed"].includes(p.status));
  const open = estimates.filter((e) => e.number && e.date && e.date >= cutoff && !attachedByNumber.has(e.number));

  for (const e of open) {
    const num = jobNumberOf(e.customer);
    if (num) {
      const p = projects.find((x) => x.projectNumber === num);
      if (p && p.billingType !== "tm") plan.attach.push({ e, p, why: `customer is QuickBooks job ${num}` });
      continue; // a numbered job White Board doesn't have is reported by the job comparison, not here
    }
    const key = normName(e.customer);
    const byValue = projects.filter((p) => p.billingType !== "tm" && p.value != null && cents(p.value, e.total) && normName(p.customer) === key && !hasQuote.has(p.id));
    const rivals = open.filter((o) => o.number !== e.number && cents(o.total, e.total) && normName(o.customer) === key);
    if (byValue.length === 1 && !rivals.length) {
      plan.suggestions.push({ e, jobs: byValue });
      continue;
    }
    const jobs = eligible.filter((p) => normName(p.customer) === key && !hasQuote.has(p.id));
    if (!jobs.length) continue; // no White Board job for this customer: a quote not won (yet)
    if (e.date! >= suggestCutoff && jobs.length <= 3) plan.suggestions.push({ e, jobs });
    else plan.notListed++;
  }

  // Two quotes must not land on the same job in one run: the later ones become suggestions.
  const seen = new Set<string>();
  plan.attach = plan.attach.filter((a) => {
    if (seen.has(a.p.id)) {
      plan.suggestions.push({ e: a.e, jobs: [a.p] });
      return false;
    }
    seen.add(a.p.id);
    return true;
  });
  return plan;
}

// ---------- invoices ----------

export type QbInvoiceLite = { id: string; no: string; date: string; amount: number; balance: number; customer: string; text: string };
export type QuoteForBilling = { id: string; number: string; total: number; quoteDate: string | null; customer: string | null; billedInvoiceNo: string | null; projectNumber: string | null; name: string; status: string };

export type InvoicePlan = {
  recorded: { q: QuoteForBilling; i: QbInvoiceLite; why: string }[];
  suggestions: { q: QuoteForBilling; cands: QbInvoiceLite[] }[];
  doneNotInvoiced: QuoteForBilling[];
  stillOpen: number;
};

// An invoice is recorded against a quote only when it is clearly that quote's invoice: same amount, dated on or after
// the quote, not already on another quote, AND billed to the job's QuickBooks number, or its text names the quote, or it
// is the only such invoice for the customer while the quote is the only open quote of that customer and amount.
export function planInvoiceRecord(invoices: QbInvoiceLite[], quotes: QuoteForBilling[]): InvoicePlan {
  const taken = new Set(quotes.filter((q) => q.billedInvoiceNo).map((q) => q.billedInvoiceNo));
  const open = quotes.filter((q) => !q.billedInvoiceNo);
  const free = invoices.filter((i) => !taken.has(i.no));
  const claimed = new Set<string>();
  const plan: InvoicePlan = { recorded: [], suggestions: [], doneNotInvoiced: [], stillOpen: 0 };

  for (const q of open) {
    const cands = free.filter((i) => cents(i.amount, q.total) && (!q.quoteDate || i.date >= q.quoteDate) && !claimed.has(i.no));
    if (!cands.length) continue;
    const namesQuote = (i: QbInvoiceLite) => new RegExp(`quote\\s*#?\\s*${q.number.replace(/[^0-9A-Za-z]/g, "")}\\b`, "i").test(i.text);
    const onJob = (i: QbInvoiceLite) => !!q.projectNumber && jobNumberOf(i.customer) === q.projectNumber;
    const strong = cands.filter((i) => onJob(i) || namesQuote(i));
    let pick: QbInvoiceLite | null = strong.length === 1 ? strong[0] : null;
    let why = pick ? (onJob(pick) ? `invoice is billed to job ${q.projectNumber}` : `invoice text names quote #${q.number}`) : "";
    if (!pick && !strong.length) {
      const sameCust = cands.filter((i) => normName(i.customer) === normName(q.customer));
      const rivals = open.filter((o) => o.id !== q.id && cents(o.total, q.total) && normName(o.customer) === normName(q.customer));
      if (sameCust.length === 1 && !rivals.length) {
        pick = sameCust[0];
        why = "only invoice with this amount for the customer, and the only such open quote";
      }
    }
    if (pick) {
      claimed.add(pick.no);
      plan.recorded.push({ q, i: pick, why });
    } else {
      const likely = cands.filter((i) => normName(i.customer) === normName(q.customer) || onJob(i));
      if (likely.length) plan.suggestions.push({ q, cands: likely.slice(0, 4) });
    }
  }
  const recordedIds = new Set(plan.recorded.map((r) => r.q.id));
  plan.doneNotInvoiced = open.filter((q) => !recordedIds.has(q.id) && (q.status === "complete" || q.status === "billed"));
  plan.stillOpen = open.length - plan.recorded.length;
  return plan;
}
