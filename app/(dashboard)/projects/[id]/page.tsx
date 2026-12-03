import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq, inArray, ne } from "drizzle-orm";
import { JOB_KIND_COLORS, JOB_KIND_LABELS, cleanJobKind } from "@/lib/job-kinds";
import { db } from "@/lib/db";
import { findConflicts, rangeLabel, type SchedRow } from "@/lib/schedule";
import ScheduleSection from "./schedule-section";
import { crewSchedule, projects, milestones, dailyLogs, lineItems, expenses, invoices, payApps, sovItems, sovEntries, billingRates, billingTasks, tmInvoices, jsaForms, leakNumbers, receipts, omReports, projectQuotes } from "@/lib/db/schema";
import { getSessionAndProfile, isSafetyViewer } from "@/lib/auth/current-user";
import { canAccessCompany, getWorkspace, switchCompanyUrl } from "@/lib/auth/company";
import MilestoneSection from "./milestone-section";
import LogSection from "./log-section";
import BudgetSection from "./budget-section";
import QuickBooksCard from "./quickbooks-card";
import QuoteCard from "./quote-card";
import BidReference from "./bid-reference";
import ProjectDocuments from "./project-documents";
import OmReportSection from "./om-report-section";
import { upgradeOmData } from "@/lib/om-report";
import { sortedPayApps, rollupAt } from "@/lib/sov";

// White Board's own billed-to-date (pay apps) and cost (receipts, expenses and
// vendor invoices), the same figures the Budget section shows.
function whiteboardFigures(b: {
  expenses: { amount: string }[];
  invoices: { amount: string }[];
  receipts: { amount: string }[];
  payApps: Parameters<typeof sortedPayApps>[0];
  sovItems: Parameters<typeof rollupAt>[0];
  sovEntries: Parameters<typeof rollupAt>[1];
}) {
  const ordered = sortedPayApps(b.payApps);
  const roll = ordered.length ? rollupAt(b.sovItems, b.sovEntries, ordered, ordered.length - 1) : null;
  const cost = [...b.expenses, ...b.invoices, ...b.receipts].reduce((sum, x) => sum + Number(x.amount || 0), 0);
  return { billed: roll ? roll.totalCompleted : null, cost };
}
import BillingSection, { type QbStatus } from "./billing-section";
import { getConnection, qbConfig } from "@/lib/quickbooks";
import JsaSection from "./jsa-section";
import EquipmentSection from "./equipment-section";
import ReceiptSection from "./receipt-section";
import { getPeople } from "@/lib/people";

export default async function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const project = await db.query.projects.findFirst({ where: eq(projects.id, id) });
  if (!project || !(await canAccessCompany(project.companyId))) notFound();
  // A link into another of their companies (a bookmark, say) switches company first.
  const workspace = await getWorkspace();
  if (workspace?.active && workspace.active.id !== project.companyId) redirect(switchCompanyUrl(project.companyId, `/projects/${id}`));

  const current = await getSessionAndProfile();
  const isAdmin = current?.profile.role === "admin";
  // Safety coordinator: schedule, JSAs and daily logs only, read-only.
  const readOnly = !!current && isSafetyViewer(current.profile);
  const people = await getPeople(project.companyId);
  const isTm = project.billingType === "tm";

  // Tap division: an FWI hot tap is never billed on its own, it goes on the invoice of the job it was done for.
  const jobKind = cleanJobKind(project.jobKind);
  const isFwiTap = jobKind === "fwi_hot_tap";
  const [billedThroughJob, tapsBilledHere] = await Promise.all([
    isFwiTap && project.billedThroughProjectId ? db.query.projects.findFirst({ where: eq(projects.id, project.billedThroughProjectId) }) : Promise.resolve(undefined),
    isAdmin ? db.select().from(projects).where(eq(projects.billedThroughProjectId, id)) : Promise.resolve([] as (typeof projects.$inferSelect)[]),
  ]);

  // O&M crews fill out a field report per job (the sections depend on the kind of job).
  const isOm = project.companyId === "om";

  const [projectMilestones, projectLogs, projectLineItems, projectJsas, projectLeakNumbers, projectTaskNumbers, projectOmReports, projectBilledRanges, projectQuoteRows] = await Promise.all([
    db.select().from(milestones).where(eq(milestones.projectId, id)),
    db.select().from(dailyLogs).where(eq(dailyLogs.projectId, id)),
    db.select().from(lineItems).where(eq(lineItems.projectId, id)),
    db.select().from(jsaForms).where(eq(jsaForms.projectId, id)),
    db.select().from(leakNumbers).where(eq(leakNumbers.projectId, id)),
    db.select({ taskNumber: billingTasks.taskNumber, closed: billingTasks.closed, createdAt: billingTasks.createdAt }).from(billingTasks).where(eq(billingTasks.projectId, id)),
    isOm ? db.select().from(omReports).where(eq(omReports.projectId, id)) : Promise.resolve([] as typeof omReports.$inferSelect[]),
    // Last day of daily logs already billed on a pay application (everyone sees the date, not the money).
    isTm ? Promise.resolve([] as { logTo: string | null }[]) : db.select({ logTo: payApps.logTo }).from(payApps).where(eq(payApps.projectId, id)),
    // The quote a small job is billed from. Foremen only learn that one exists (so they can flag a change); prices stay admin-only.
    isTm ? Promise.resolve([] as typeof projectQuotes.$inferSelect[]) : db.select().from(projectQuotes).where(eq(projectQuotes.projectId, id)),
  ]);

  // Who is scheduled to this job, and whether any of them is also booked on a different job the same days.
  const scheduleRows = await db.select().from(crewSchedule).where(eq(crewSchedule.projectId, id));
  const asSched = (r: typeof crewSchedule.$inferSelect): SchedRow => ({ id: r.id, projectId: r.projectId, person: r.person, startDate: r.startDate, endDate: r.endDate, location: r.location, taskNumber: r.taskNumber, note: r.note });
  const otherRows = scheduleRows.length
    ? await db.select().from(crewSchedule).where(and(eq(crewSchedule.companyId, project.companyId), ne(crewSchedule.projectId, id), inArray(crewSchedule.person, [...new Set(scheduleRows.map((r) => r.person))])))
    : [];
  const otherJobs = otherRows.length ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, [...new Set(otherRows.map((r) => r.projectId))])) : [];
  const otherJobName = new Map(otherJobs.map((j) => [j.id, j.name]));
  const clashes = findConflicts([...scheduleRows.map(asSched), ...otherRows.map(asSched)]);
  const todayChicago = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const scheduleView = scheduleRows
    .slice()
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.person.localeCompare(b.person))
    .map((r) => {
      const hits = (clashes.get(r.id) || []).filter((o) => o.projectId !== id);
      return {
        id: r.id,
        person: r.person,
        startDate: r.startDate,
        endDate: r.endDate,
        range: rangeLabel(r),
        location: r.location,
        taskNumber: r.taskNumber,
        note: r.note,
        clash: hits.length ? `Also scheduled on ${hits.map((o) => `${otherJobName.get(o.projectId) || "another job"} (${rangeLabel(o)})`).join("; ")}` : null,
        past: r.endDate < todayChicago,
      };
    });

  // Unit-price jobs with a line-item list: the daily log records what was installed per line item.
  const production = !isTm && projectLineItems.length > 0;
  const billedThrough = projectBilledRanges.map((r) => r.logTo).filter((d): d is string => !!d).sort().pop() || null;

  let budgetData: {
    expenses: typeof expenses.$inferSelect[];
    invoices: typeof invoices.$inferSelect[];
    payApps: typeof payApps.$inferSelect[];
    sovItems: typeof sovItems.$inferSelect[];
    sovEntries: typeof sovEntries.$inferSelect[];
    receipts: typeof receipts.$inferSelect[];
  } | null = null;
  let billingData: {
    billingRates: typeof billingRates.$inferSelect[];
    billingTasks: typeof billingTasks.$inferSelect[];
    tmInvoices: typeof tmInvoices.$inferSelect[];
  } | null = null;
  let qbStatus: QbStatus = { configured: false, connected: false, companyName: null, realmId: null };
  if (isAdmin) {
    const conn = await getConnection(project.companyId);
    qbStatus = { configured: qbConfig().configured, connected: !!conn, companyName: conn?.companyName ?? null, realmId: conn?.realmId ?? null };
    const [projectExpenses, projectInvoices, projectPayApps, projectSovItems, projectSovEntries, projectReceipts] = await Promise.all([
      db.select().from(expenses).where(eq(expenses.projectId, id)),
      db.select().from(invoices).where(eq(invoices.projectId, id)),
      db.select().from(payApps).where(eq(payApps.projectId, id)),
      db.select().from(sovItems).where(eq(sovItems.projectId, id)),
      db.select().from(sovEntries).where(eq(sovEntries.projectId, id)),
      db.select().from(receipts).where(eq(receipts.projectId, id)),
    ]);
    budgetData = {
      expenses: projectExpenses,
      invoices: projectInvoices,
      payApps: projectPayApps,
      sovItems: projectSovItems,
      sovEntries: projectSovEntries,
      receipts: projectReceipts,
    };

    if (isTm) {
      const [projectBillingRates, projectBillingTasks, projectTmInvoices] = await Promise.all([
        db.select().from(billingRates).where(eq(billingRates.projectId, id)),
        db.select().from(billingTasks).where(eq(billingTasks.projectId, id)),
        db.select().from(tmInvoices).where(eq(tmInvoices.projectId, id)),
      ]);
      billingData = {
        billingRates: projectBillingRates,
        billingTasks: projectBillingTasks,
        tmInvoices: projectTmInvoices,
      };
    }
  }

  const statusColor =
    project.status === "active"
      ? "var(--active)"
      : project.status === "upcoming"
        ? "var(--upcoming)"
        : project.status === "on_hold"
          ? "var(--hold, #b7791f)"
          : project.status === "canceled"
            ? "var(--danger)"
            : "var(--muted)";

  return (
    <div>
      <Link href="/board" style={{ display: "inline-block", marginBottom: 16, fontSize: "0.85rem", color: "var(--ink-soft)", textDecoration: "underline" }}>
        ← Back to Board
      </Link>

      <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderLeft: `4px solid ${statusColor}`, borderRadius: 12, padding: "22px 24px", marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <div>
            <span
              style={{
                background: "var(--surface-2)",
                color: "var(--ink-soft)",
                borderRadius: 20,
                padding: "3px 10px",
                fontSize: "0.72rem",
                fontWeight: 700,
                textTransform: "uppercase",
              }}
            >
              {project.status.replace("_", " ")}
            </span>
            {JOB_KIND_COLORS[jobKind] && (
              <span style={{ marginLeft: 8, background: JOB_KIND_COLORS[jobKind]!, color: "#fff", borderRadius: 20, padding: "3px 10px", fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase" }}>
                {JOB_KIND_LABELS[jobKind]}
              </span>
            )}
            {project.projectNumber ? (
              <span style={{ marginLeft: 8, color: "var(--muted)", fontFamily: "var(--font-mono)", fontSize: "0.82rem", fontWeight: 600 }}>
                #{project.projectNumber}
              </span>
            ) : (
              !isFwiTap &&
              (project.status === "active" || project.status === "upcoming") && (
                <span style={{ marginLeft: 8, background: "#ffe699", color: "#5c4400", borderRadius: 20, padding: "3px 10px", fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase" }}>
                  No QuickBooks #
                </span>
              )
            )}
            <h1 style={{ fontSize: "1.6rem", marginTop: 6 }}>{project.name}</h1>
            {project.customer && <div style={{ color: "var(--ink-soft)", fontWeight: 600 }}>{project.customer}</div>}
            {project.location && <div style={{ color: "var(--muted)" }}>{project.location}</div>}
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px,1fr))", gap: 16, marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--border)" }}>
          <Fact label="Start Date" value={project.startDate || "—"} />
          <Fact label="Completion Date" value={project.endDate || "—"} />
          <Fact label="Duration" value={project.duration || "—"} />
          {!readOnly && <Fact label="Project Value" value={project.value ? `$${Number(project.value).toLocaleString()}` : "—"} />}
          <Fact label="Project Manager" value={project.pm || "—"} />
          <Fact label="Crew" value={project.crew?.length ? project.crew.join(", ") : "Unassigned"} />
        </div>
      </div>

      {project.notes?.trim() && (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderLeft: "4px solid var(--rust)", borderRadius: 12, padding: "14px 18px", marginBottom: 20 }}>
          <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--muted)", marginBottom: 6 }}>Notes from the office</div>
          <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "0.95rem", lineHeight: 1.5 }}>{project.notes}</div>
        </div>
      )}

      {isFwiTap && (
        <div style={{ background: "var(--surface)", border: `1px solid ${JOB_KIND_COLORS.fwi_hot_tap}`, borderRadius: 12, padding: "14px 18px", marginBottom: 20, fontSize: "0.88rem" }}>
          <div style={{ fontWeight: 700, marginBottom: 2 }}>Not billed on its own</div>
          {billedThroughJob ? (
            <div style={{ color: "var(--ink-soft)" }}>
              This tap is billed through{" "}
              <Link href={`/projects/${billedThroughJob.id}`} style={{ color: "inherit", fontWeight: 600, textDecoration: "underline" }}>
                {billedThroughJob.projectNumber ? `${billedThroughJob.projectNumber} · ` : ""}
                {billedThroughJob.name}
              </Link>
              . Put it on that job&apos;s invoice.
            </div>
          ) : (
            <div style={{ color: "var(--danger)" }}>It isn&apos;t linked to a job yet. Edit it on the Board and pick the job it is billed through.</div>
          )}
        </div>
      )}

      {isAdmin && !readOnly && tapsBilledHere.length > 0 && (
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderLeft: `4px solid ${JOB_KIND_COLORS.fwi_hot_tap}`, borderRadius: 12, padding: "14px 18px", marginBottom: 20, fontSize: "0.88rem" }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>FWI hot taps billed through this job</div>
          <div style={{ color: "var(--muted)", fontSize: "0.8rem", marginBottom: 8 }}>The tap crew does these, but they go on this job&apos;s invoice, not their own.</div>
          {tapsBilledHere
            .slice()
            .sort((a, b) => (a.startDate || "").localeCompare(b.startDate || ""))
            .map((t) => (
              <div key={t.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0", borderTop: "1px solid var(--border)" }}>
                <Link href={`/projects/${t.id}`} style={{ color: "inherit", textDecoration: "underline" }}>
                  {t.name}
                </Link>
                <span style={{ color: "var(--muted)", fontSize: "0.8rem", textTransform: "capitalize", whiteSpace: "nowrap" }}>
                  {t.status.replace("_", " ")}
                  {t.startDate ? ` · ${t.startDate}` : ""}
                </span>
              </div>
            ))}
        </div>
      )}

      {isAdmin && !readOnly && budgetData && !isFwiTap && (
        <QuickBooksCard companyId={project.companyId} projectNumber={project.projectNumber} projectName={project.name} wb={whiteboardFigures(budgetData)} quoteInvoiceNos={projectQuoteRows.map((q) => q.billedInvoiceNo).filter((n): n is string => !!n)} />
      )}

      {/* Small jobs billed from a quote. Jobs with a schedule of values or pay apps are billed another way, so the card only shows there once a quote is attached. */}
      {isAdmin && !readOnly && budgetData && !isTm && !isFwiTap && (projectQuoteRows.length > 0 || (!budgetData.payApps.length && !budgetData.sovItems.length)) && (
        <QuoteCard
          projectId={id}
          customer={project.customer}
          jobStatus={project.status}
          qb={qbStatus}
          quotes={projectQuoteRows
            .slice()
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            .map((q) => ({
              id: q.id,
              number: q.number,
              quoteDate: q.quoteDate,
              customer: q.customer,
              total: Number(q.total),
              status: q.status,
              expires: q.expires,
              qbLink: q.qbLink,
              lines: q.lines || [],
              fileId: q.fileId,
              billedInvoiceNo: q.billedInvoiceNo,
              billedDate: q.billedDate,
              billedAmount: q.billedAmount == null ? null : Number(q.billedAmount),
              billedBy: q.billedBy,
              qbInvoiceId: q.qbInvoiceId,
            }))}
          logs={projectLogs.map((l) => ({ id: l.id, date: l.date, foreman: l.foreman, description: l.description, scopeChange: l.scopeChange }))}
        />
      )}

      {!readOnly && <div style={{ marginBottom: 20 }}>
        {isAdmin && budgetData ? (
          <>
          <BudgetSection
            projectId={id}
            contractValue={project.value}
            expenses={budgetData.expenses}
            invoices={budgetData.invoices}
            payApps={budgetData.payApps}
            sovItems={budgetData.sovItems}
            sovEntries={budgetData.sovEntries}
            productionDates={projectLogs.filter((l) => l.quantities?.length).map((l) => l.date)}
            showProduction={!isTm}
            receipts={budgetData.receipts.map((r) => ({
              id: r.id,
              date: r.date,
              vendor: r.vendor,
              amount: r.amount,
              category: r.category,
              lineItem: r.lineItem,
              note: r.note,
              aiAmount: r.aiAmount,
              submittedBy: r.submittedBy,
            }))}
          />
          <ProjectDocuments projectId={id} />
          <BidReference projectId={id} companyId={project.companyId} />
          </>
        ) : (
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 20 }}>
            <h3 style={{ fontSize: "1.02rem", textTransform: "uppercase", marginBottom: 10 }}>Budget</h3>
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>🔒 Budget is visible to admins only.</p>
          </div>
        )}
      </div>}

      {isAdmin && isTm && billingData && (
        <div style={{ marginBottom: 20 }}>
          <BillingSection
            projectId={id}
            billingRates={billingData.billingRates}
            billingTasks={billingData.billingTasks}
            tmInvoices={billingData.tmInvoices}
            qb={qbStatus}
            siteLinesDefault={!/atmos/i.test(project.customer || "")}
            logSites={projectLogs.map((l) => ({ task: l.taskNumber, date: l.date, address: l.address }))}
          />
        </div>
      )}

      <div style={{ marginBottom: 20 }}>
        <ScheduleSection projectId={id} rows={scheduleView} names={people.names} taskNumbers={projectTaskNumbers.map((t) => t.taskNumber).sort()} defaultLocation={project.location || ""} readOnly={readOnly} />
      </div>

      <div style={{ marginBottom: 20 }}>
        <MilestoneSection projectId={id} milestones={projectMilestones} readOnly={readOnly} />
      </div>

      <div style={{ marginBottom: 20 }}>
        <JsaSection projectId={id} jsas={projectJsas} people={people.names} usualCrews={people.usualCrews} readOnly={readOnly} />
      </div>

      {!readOnly && (
        <>
          <div style={{ marginBottom: 20 }}>
            <ReceiptSection projectId={id} billingType={project.billingType} lineItems={projectLineItems.map((li) => ({ itemNo: li.itemNo, description: li.description }))} />
          </div>

          <div style={{ marginBottom: 20 }}>
            <EquipmentSection projectId={id} />
          </div>
        </>
      )}

      {isOm && (
        <div style={{ marginBottom: 20 }}>
          <OmReportSection
            projectId={id}
            reports={projectOmReports.map((r) => ({
              id: r.id,
              date: r.date,
              jobType: r.jobType,
              extras: r.extras || [],
              data: upgradeOmData(r.data || {}),
              photos: r.photos || [],
              technician: r.technician,
              signature: r.signature,
              submittedBy: r.submittedBy,
              editedAt: r.editedAt ? r.editedAt.toISOString() : null,
              editedBy: r.editedBy,
            }))}
            isAdmin={isAdmin}
            readOnly={readOnly}
            people={people.names}
            defaultAddress={project.location || ""}
          />
        </div>
      )}

      <LogSection
        projectId={id}
        logs={projectLogs}
        lineItems={projectLineItems}
        leakNumbers={projectLeakNumbers
          .map((l) => ({ value: l.leakNumber, label: l.address ? `${l.leakNumber} — ${l.address}` : l.leakNumber, task: l.taskNumber }))
          .sort((a, b) => b.value.localeCompare(a.value, undefined, { numeric: true }))}
        // Most recent task request first (see newestFirst).
        taskNumbers={newestFirst(projectTaskNumbers.filter((t) => !t.closed), projectLogs)}
        closedTaskNumbers={newestFirst(projectTaskNumbers.filter((t) => t.closed), projectLogs)}
        // A job with several task requests (one Atmos job for all of them): foremen pick their task request before seeing logs.
        multiTask={projectTaskNumbers.length >= 2}
        people={people.names}
        usualCrews={people.usualCrews}
        isAdmin={isAdmin}
        production={production}
        billedThrough={billedThrough}
        hasQuote={projectQuoteRows.length > 0}
        readOnly={readOnly}
      />
    </div>
  );
}

// Most recent first: a task request counts as recent from the day it was added or last worked (its latest daily log),
// whichever is later, by day. Within a day (or among task requests nobody has touched) the higher number comes first,
// since Atmos task numbers rise over time.
const newestFirst = (tasks: { taskNumber: string; createdAt: Date }[], logs: { taskNumber: string | null; date: string }[]) => {
  const lastLog = new Map<string, string>();
  for (const l of logs) if (l.taskNumber && l.date > (lastLog.get(l.taskNumber) || "")) lastLog.set(l.taskNumber, l.date);
  const day = (t: { taskNumber: string; createdAt: Date }) => {
    const added = t.createdAt.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const worked = lastLog.get(t.taskNumber) || "";
    return worked > added ? worked : added;
  };
  return tasks
    .slice()
    .sort((a, b) => day(b).localeCompare(day(a)) || b.taskNumber.localeCompare(a.taskNumber, undefined, { numeric: true }))
    .map((t) => t.taskNumber);
};

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: "0.7rem", textTransform: "uppercase", color: "var(--muted)" }}>{label}</div>
      <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, marginTop: 3 }}>{value}</div>
    </div>
  );
}
