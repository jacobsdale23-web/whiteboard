"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import type { CompanyReport, SyncReport } from "@/lib/qb-sync";
import { runQbSyncNow } from "./actions";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

type Run = { id: string; startedAt: string; finishedAt: string | null; trigger: string; dryRun: boolean; ok: boolean; report: SyncReport | null };

// The latest Monday/Friday QuickBooks check (or "Run now"), leading with what needs action.
export default function SyncReportView({ runs, companyId }: { runs: Run[]; companyId: string }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const latest = runs[0];
  const lastReal = runs.find((r) => !r.dryRun && r.finishedAt);
  const go = (dry: boolean) =>
    start(async () => {
      setNote(null);
      const r = await runQbSyncNow(dry);
      setNote(r.error ? { ok: false, text: r.error } : { ok: true, text: r.message || "Done." });
    });

  const mine = latest?.report?.companies.find((c) => c.companyId === companyId);
  const others = latest?.report?.companies.filter((c) => c.companyId !== companyId) || [];

  return (
    <section style={{ marginBottom: 28, paddingBottom: 18, borderBottom: "1px solid var(--border)" }}>
      <h3 style={{ fontSize: "1.05rem", marginBottom: 2 }}>Monday/Friday QuickBooks check</h3>
      <p style={{ color: "var(--muted)", fontSize: "0.8rem", marginBottom: 10 }}>
        Refreshes QuickBooks income, cost and hours on every job, compares job numbers, attaches quotes and records their invoices (certain matches only). Reads QuickBooks; never changes it.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 10, fontSize: "0.85rem" }}>
        <span>
          {latest ? (
            <>
              Last run <strong>{when(latest.startedAt)}</strong> ({latest.trigger === "cron" ? "scheduled" : "run by hand"}
              {latest.dryRun ? ", preview only: nothing saved" : ""}){!latest.finishedAt ? " — still running or stopped early" : latest.ok ? "" : " — with errors"}.
              {lastReal && lastReal !== latest ? <> Last saved run {when(lastReal.startedAt)}.</> : null}
            </>
          ) : (
            "No run yet."
          )}
        </span>
        <button disabled={pending} onClick={() => go(false)} style={btn}>
          {pending ? "Running… (up to a few minutes)" : "Run now"}
        </button>
        <button disabled={pending} onClick={() => go(true)} style={btn} title="Read QuickBooks and show the results without saving anything">
          Preview
        </button>
      </div>
      {note && <p style={{ ...noteStyle, borderColor: note.ok ? "var(--active)" : "var(--danger)", color: note.ok ? undefined : "var(--danger)" }}>{note.text}</p>}
      {mine && <CompanyBlock c={mine} dryRun={!!latest?.dryRun} />}
      {others.length > 0 && (
        <p style={{ fontSize: "0.82rem", color: "var(--muted)", marginTop: 8 }}>
          Other companies:{" "}
          {others.map((c, i) => (
            <span key={c.companyId}>
              {i ? "; " : ""}
              {c.companyName}: {c.skipped || c.error || `${c.jobsRead} jobs, ${c.newQbJobs?.length || 0} new in QuickBooks, ${c.invoices?.doneNotInvoiced.length || 0} done but not invoiced`}
            </span>
          ))}
          . Switch company to see its details.
        </p>
      )}
    </section>
  );
}

function CompanyBlock({ c, dryRun }: { c: CompanyReport; dryRun: boolean }) {
  if (c.skipped) return <p style={{ fontSize: "0.88rem" }}>{c.companyName}: skipped — {c.skipped}</p>;
  if (c.error) return <p style={{ fontSize: "0.88rem", color: "var(--danger)" }}>{c.companyName}: {c.error}</p>;
  const q = c.quotes;
  const inv = c.invoices;
  return (
    <div style={{ fontSize: "0.88rem" }}>
      {c.warnings.map((w, i) => (
        <p key={i} style={{ ...noteStyle, borderColor: "var(--rust)" }}>{w}</p>
      ))}
      {inv?.doneNotInvoiced.length ? (
        <List title={`Done but not invoiced (${inv.doneNotInvoiced.length})`} hint="Finished work with a quote and no invoice found in QuickBooks: bill these.">
          {inv.doneNotInvoiced.map((d) => <li key={d.quote}>Quote #{d.quote} {money(d.total)} · {d.job} · job is {d.status}</li>)}
        </List>
      ) : null}
      {c.newQbJobs?.length ? (
        <List title={`New in QuickBooks, not in White Board (${c.newQbJobs.length})`} hint="Add them from the list further down. ★ = started in the last 30 days (or newest number, no start date): the field may be clocking into it now.">
          {c.newQbJobs.map((j) => <li key={j.number}>{j.recent ? "★ " : ""}<Mono>{j.number}</Mono> {j.name}{j.customer ? ` · ${j.customer}` : ""}{j.start ? ` · starts ${j.start}` : ""}</li>)}
        </List>
      ) : null}
      {c.wbNotInQb?.length ? (
        <List title={`White Board numbers QuickBooks doesn't have (${c.wbNotInQb.length})`} hint="Likely a typo, or a job not created in QuickBooks yet.">
          {c.wbNotInQb.map((p) => <li key={p.id}><Mono>{p.number}</Mono> <Link href={`/projects/${p.id}`} style={{ textDecoration: "underline" }}>{p.name}</Link> · {p.status}</li>)}
        </List>
      ) : null}
      {c.wbNoNumber?.filter((p) => p.maybe).length ? (
        <List title="Open jobs with no number that look like they now exist in QuickBooks" hint="A guess from words in common; check before giving the job that number.">
          {c.wbNoNumber.filter((p) => p.maybe).map((p) => <li key={p.id}><Link href={`/projects/${p.id}`} style={{ textDecoration: "underline" }}>{p.name}</Link> → maybe {p.maybe}</li>)}
        </List>
      ) : null}
      {q?.suggestions.length ? (
        <List title={`Quote suggestions — not attached (${q.suggestions.length})`} hint="Possible matches only. Attach the quote on the job page if it's right.">
          {q.suggestions.map((s) => <li key={s.number}>Quote #{s.number} {money(s.total)} ({s.customer}, {s.date}) “{s.scope}” may belong to: {s.jobs.join("; ")}</li>)}
        </List>
      ) : null}
      {inv?.suggestions.length ? (
        <List title={`Invoice suggestions — not recorded (${inv.suggestions.length})`} hint="Possible matches only.">
          {inv.suggestions.map((s) => <li key={s.quote}>Quote #{s.quote} {money(s.total)} ({s.job}) may be invoice {s.invoices.join("; ")}</li>)}
        </List>
      ) : null}
      {c.costOverIncome?.length ? (
        <List title={`QuickBooks cost is more than income (${c.costOverIncome.length})`} hint={c.companyId === "om" ? "O&M has no hourly cost rates in QuickBooks, so this isn't meaningful there." : "Often just a job not billed yet."}>
          {c.costOverIncome.map((j) => <li key={j.number}><Mono>{j.number}</Mono> {j.name} · income {money(j.income)} · cost {money(j.cost)}</li>)}
        </List>
      ) : null}
      {c.changes?.length ? (
        <List title={`Biggest changes in QuickBooks totals${c.firstRun ? " (against the last Projects-page copy)" : " since the last check"}`} hint="">
          {c.changes.map((j) => <li key={j.number}><Mono>{j.number}</Mono> {j.name} · income {money(j.incomeWas)} → {money(j.incomeNow)} · cost {money(j.costWas)} → {money(j.costNow)}</li>)}
        </List>
      ) : null}

      <p style={{ color: "var(--muted)", fontSize: "0.82rem", margin: "10px 0" }}>
        {c.jobsRead} jobs read{c.totals ? ` (income ${money(c.totals.income)}, cost ${money(c.totals.cost)})` : ""}; {dryRun ? "nothing saved (preview)" : `${c.upserted ?? 0} jobs' totals refreshed`}.
        {q && !q.error ? ` Quotes: ${q.attached.length} attached${q.statusUpdates.length ? `, ${q.statusUpdates.length} status updates` : ""}${q.totalChanged.length ? `, ${q.totalChanged.length} changed total in QuickBooks` : ""}${q.notListed ? `, ${q.notListed} not listed (no safe match)` : ""}.` : ""}
        {inv && !inv.error ? ` Invoices: ${inv.imported} copied, ${inv.recorded.length} recorded on quotes, ${inv.stillOpen} quotes still unbilled.` : ""}
        {c.ignoredQbNumbers?.length ? ` Known and left alone: ${c.ignoredQbNumbers.join(", ")}.` : ""}
        {c.nameDiffs?.length ? ` ${c.nameDiffs.length} same-number name differences (listed below).` : ""}
      </p>
      {q?.error && <p style={{ color: "var(--danger)" }}>Quotes step failed: {q.error}</p>}
      {inv?.error && <p style={{ color: "var(--danger)" }}>Invoices step failed: {inv.error}</p>}
      {q?.attached.length ? (
        <List title="Quotes attached" hint="">
          {q.attached.map((a) => <li key={a.number}>Quote #{a.number} {money(a.total)} → {a.job}{a.pdf ? " (with PDF)" : " (no PDF)"}</li>)}
        </List>
      ) : null}
      {q?.totalChanged.length ? (
        <List title="Quote totals changed in QuickBooks" hint="White Board keeps the total as attached.">
          {q.totalChanged.map((t) => <li key={t.number}>Quote #{t.number}: {money(t.was)} → {money(t.now)}</li>)}
        </List>
      ) : null}
      {inv?.recorded.length ? (
        <List title="Invoices recorded on quotes" hint="">
          {inv.recorded.map((r) => <li key={r.quote}>Quote #{r.quote} ({r.job}) → invoice #{r.invoice}, {r.date}, {money(r.amount)}</li>)}
        </List>
      ) : null}
      {c.jobs?.length ? (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>All job totals from QuickBooks ({c.jobs.length})</summary>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", fontSize: "0.8rem", borderCollapse: "collapse", marginTop: 6 }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--muted)" }}>
                  {["Job", "Status", "Income", "Expenses", "Labor", "Cost", "Hours", "Before: income / cost"].map((h) => <th key={h} style={cell}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {c.jobs.map((j) => (
                  <tr key={j.number}>
                    <td style={cell}><Mono>{j.number}</Mono> {j.name}</td>
                    <td style={cell}>{j.status || ""}</td>
                    <td style={cell}>{money(j.income)}</td>
                    <td style={cell}>{money(j.expense)}</td>
                    <td style={cell}>{money(j.labor)}</td>
                    <td style={cell}>{money(j.cost)}</td>
                    <td style={cell}>{j.hours ?? ""}</td>
                    <td style={cell}>{j.prevIncome == null ? "new" : `${money(j.prevIncome)} / ${money(j.prevCost || 0)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  );
}

function List({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <h4 style={{ fontSize: "0.92rem", marginBottom: 2 }}>{title}</h4>
      {hint && <p style={{ color: "var(--muted)", fontSize: "0.78rem", marginBottom: 4 }}>{hint}</p>}
      <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.55 }}>{children}</ul>
    </div>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => <span style={{ fontFamily: "var(--font-mono)", color: "var(--muted)" }}>{children}</span>;
const btn: React.CSSProperties = { background: "var(--surface-2)", color: "var(--ink)", border: "none", borderRadius: 6, padding: "7px 12px", fontWeight: 600, cursor: "pointer", fontSize: "0.8rem" };
const noteStyle: React.CSSProperties = { border: "1px solid var(--border)", borderLeftWidth: 4, borderRadius: 8, padding: "8px 12px", fontSize: "0.85rem", marginBottom: 10 };
const cell: React.CSSProperties = { padding: "4px 6px", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
