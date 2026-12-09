// Run: npm test   (node's built-in test runner; node strips the TypeScript types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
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
  type QbEstimate,
  type QbInvoiceLite,
  type QuoteForBilling,
  type WbJobForQuotes,
} from "../lib/qb-sync-match.ts";
import { compareJobs } from "../lib/qb-compare.ts";

const TODAY = "2026-12-09";

test("jobNumberOf reads the QuickBooks job number from a customer name", () => {
  assert.equal(jobNumberOf("26090 - Good Day Meter Loop"), "26090");
  assert.equal(jobNumberOf("26TRAIN - Training"), "26TRAIN");
  assert.equal(jobNumberOf("Atmos Energy"), null);
  assert.equal(jobNumberOf("Atmos - 2026 Taps"), null);
});

test("qbJobKey keeps this year's numbered jobs for fwi and every job for other companies", () => {
  assert.deepEqual(qbJobKey("fwi", "26108 - Riverton", "26"), { key: "26108", name: "Riverton" });
  assert.deepEqual(qbJobKey("fwi", "26000 - SHOP", "26"), { key: "26000", name: "SHOP" });
  assert.equal(qbJobKey("fwi", "25040 - Old job", "26"), null);
  assert.equal(qbJobKey("fwi", "Atmos - 2026 Taps", "26"), null);
  assert.deepEqual(qbJobKey("om", "25040 - Old job", "26"), { key: "25040", name: "Old job" });
  assert.deepEqual(qbJobKey("om", "Livingston Parish GUD #1", "26"), { key: "Livingston Parish GUD #1", name: "Livingston Parish GUD #1" });
});

test("parsePnlByCustomer sums income and costs per customer column, skipping total columns", () => {
  const report = {
    Columns: {
      Column: [
        { ColTitle: "", ColType: "Account" },
        { ColTitle: "26101 - A", MetaData: [{ Name: "ColKey", Value: "101" }] },
        { ColTitle: "26102 - B", MetaData: [{ Name: "ColKey", Value: "102" }] },
        { ColTitle: "Total", MetaData: [{ Name: "ColKey", Value: "total" }] },
      ],
    },
    Rows: {
      Row: [
        { group: "Income", Summary: { ColData: [{ value: "Total Income" }, { value: "1,000.00" }, { value: "" }, { value: "1000.00" }] } },
        { group: "COGS", Summary: { ColData: [{ value: "Total COGS" }, { value: "200.00" }, { value: "50" }, { value: "250" }] } },
        { group: "GrossProfit", Summary: { ColData: [{ value: "Gross" }, { value: "800" }, { value: "-50" }, { value: "750" }] } },
        { group: "Expenses", Summary: { ColData: [{ value: "Total Expenses" }, { value: "100.10" }, { value: "0" }, { value: "100.10" }] } },
        { group: "OtherExpenses", Summary: { ColData: [{ value: "Other" }, { value: "0.20" }, { value: "" }, { value: "0.20" }] } },
        { group: "NetIncome", Summary: { ColData: [{ value: "Net" }, { value: "699.70" }, { value: "-50" }, { value: "649.70" }] } },
      ],
    },
  };
  const m = parsePnlByCustomer(report);
  assert.deepEqual(m.get("101"), { income: 1000, expense: 300.3 });
  assert.deepEqual(m.get("102"), { income: 0, expense: 50 });
  assert.equal(m.has("total"), false);
});

test("laborByCustomer uses the entry's cost rate, else the worker's, and counts unrated hours", () => {
  const rates = new Map([["e7", 30]]);
  const m = laborByCustomer(
    [
      { CustomerRef: { value: "101" }, EmployeeRef: { value: "7" }, Hours: 8, Minutes: 30 },
      { CustomerRef: { value: "101" }, EmployeeRef: { value: "8" }, Hours: 2, Minutes: 0, CostRate: 25 },
      { CustomerRef: { value: "101" }, EmployeeRef: { value: "9" }, Hours: 1, Minutes: 0 },
      { CustomerRef: { value: "102" }, EmployeeRef: { value: "7" }, StartTime: "2026-11-02T07:00:00-06:00", EndTime: "2026-11-02T17:00:00-06:00", BreakHours: 0, BreakMinutes: 30 },
      { EmployeeRef: { value: "7" }, Hours: 4 }, // no job: ignored
    ],
    rates
  );
  assert.deepEqual(m.get("101"), { hours: 11.5, labor: 305, unratedHours: 1 });
  assert.deepEqual(m.get("102"), { hours: 9.5, labor: 285, unratedHours: 0 });
});

test("biggestChanges ranks moves since the last sync and ignores jobs new to qb_jobs", () => {
  const prev = new Map([
    ["26101", { income: 1000, cost: 500 }],
    ["26102", { income: 0, cost: 0 }],
    ["26103", { income: 10, cost: 10 }],
  ]);
  const next = [
    { number: "26101", name: "A", customer: null, status: null, income: 1500, cost: 600, hours: null },
    { number: "26102", name: "B", customer: null, status: null, income: 0, cost: 2000, hours: null },
    { number: "26103", name: "C", customer: null, status: null, income: 10, cost: 10, hours: null },
    { number: "26104", name: "D", customer: null, status: null, income: 9999, cost: 0, hours: null },
  ];
  const ch = biggestChanges(prev, next);
  assert.deepEqual(ch.map((c) => [c.number, c.delta]), [["26102", 2000], ["26101", 500]]);
  assert.deepEqual(costOverIncome(next).map((j) => j.number), ["26102"]);
});

test("isRecentJob: started in the last 30 days, or no start date and a number above White Board's", () => {
  assert.equal(isRecentJob({ number: "26050", start: "2026-11-20" }, TODAY, []), true);
  assert.equal(isRecentJob({ number: "26050", start: "2026-10-01" }, TODAY, []), false);
  assert.equal(isRecentJob({ number: "26120", start: null }, TODAY, ["26115", "26TRAIN", null]), true);
  assert.equal(isRecentJob({ number: "26100", start: null }, TODAY, ["26115"]), false);
});

test("likelyQbJob suggests a QuickBooks job for an unnumbered White Board job by shared words", () => {
  const qbOnly = [
    { name: "Riverton Lock Office Road", parent: "City of Monroe" },
    { name: "Good Day Meter Loop", parent: "Atmos" },
  ];
  assert.equal(likelyQbJob({ name: "Riverton Lock Office Rd", customer: null }, qbOnly)?.name, "Riverton Lock Office Road");
  assert.equal(likelyQbJob({ name: "Something else", customer: "Nobody" }, qbOnly), null);
});

test("compareJobs never asks for a number on an FWI hot tap and respects the ignored lists", () => {
  const wb = [
    { id: "1", name: "Tap crew", projectNumber: null, status: "active", jobKind: "fwi_hot_tap", customer: null },
    { id: "2", name: "Hot tap", projectNumber: null, status: "active", jobKind: "hot_tap", customer: null },
    { id: "3", name: "Training", projectNumber: "26TRAIN", status: "active", jobKind: "standard", customer: null },
  ];
  const qb = [
    { id: "a", number: "26006", name: "Known", parent: null, active: true, isProject: true },
    { id: "b", number: "26120", name: "New", parent: null, active: true, isProject: true },
  ];
  const c = compareJobs(wb, qb, "26");
  assert.deepEqual(c.wbNoNumber.map((p) => p.id), ["2"]);
  assert.deepEqual(c.wbNotInQb, []);
  assert.deepEqual(c.qbOnly.map((j) => j.number), ["26120"]);
});

// ---------- quotes ----------

const est = (o: Partial<QbEstimate>): QbEstimate => ({ id: "e1", number: "1600", date: "2026-12-01", total: 5600, expires: null, status: "Pending", customer: "", link: null, lines: [], ...o });
const job = (o: Partial<WbJobForQuotes>): WbJobForQuotes => ({ id: "p1", projectNumber: null, name: "Job", customer: null, status: "active", billingType: "lump_sum", value: null, sov: 0, apps: 0, ...o });

test("a quote is attached only when its customer is the job's QuickBooks number", () => {
  const p = planQuoteAttach([est({ customer: "26090 - Good Day Meter Loop" })], [job({ id: "p90", projectNumber: "26090" })], [], TODAY);
  assert.equal(p.attach.length, 1);
  assert.equal(p.attach[0].p.id, "p90");
  assert.equal(p.suggestions.length, 0);
});

test("a T&M job never gets a quote attached, and a number White Board lacks is left alone", () => {
  const p = planQuoteAttach([est({ customer: "26090 - X" }), est({ id: "e2", number: "1601", customer: "26091 - Y" })], [job({ projectNumber: "26090", billingType: "tm" })], [], TODAY);
  assert.equal(p.attach.length, 0);
  assert.equal(p.suggestions.length, 0);
});

test("a value or customer-name match is only a suggestion, never attached", () => {
  const byValue = planQuoteAttach([est({ customer: "L. King Company, LLC" })], [job({ customer: "L King Company", value: 5600 })], [], TODAY);
  assert.equal(byValue.attach.length, 0);
  assert.equal(byValue.suggestions.length, 1);

  const byName = planQuoteAttach([est({ customer: "Atmos Energy" })], [job({ id: "a", customer: "Atmos Energy" }), job({ id: "b", customer: "Atmos Energy Corp" })], [], TODAY);
  assert.equal(byName.attach.length, 0);
  assert.deepEqual(byName.suggestions[0].jobs.map((j) => j.id), ["a", "b"]);

  const old = planQuoteAttach([est({ customer: "Atmos Energy", date: "2026-09-01" })], [job({ customer: "Atmos Energy" })], [], TODAY);
  assert.equal(old.suggestions.length, 0);
  assert.equal(old.notListed, 1);
});

test("attached quotes get status refreshed and total changes reported, never re-attached", () => {
  const p = planQuoteAttach(
    [est({ customer: "26090 - X", status: "Accepted", total: 6000 })],
    [job({ id: "p90", projectNumber: "26090" })],
    [{ id: "q1", projectId: "p90", number: "1600", total: 5600, status: "Pending" }],
    TODAY
  );
  assert.equal(p.attach.length, 0);
  assert.deepEqual(p.refresh, [{ quoteId: "q1", number: "1600", from: "Pending", to: "Accepted" }]);
  assert.deepEqual(p.changed, [{ number: "1600", was: 5600, now: 6000 }]);
});

test("two quotes for the same job: only the first is attached, the other is a suggestion", () => {
  const p = planQuoteAttach([est({ customer: "26090 - X" }), est({ id: "e2", number: "1601", customer: "26090 - X" })], [job({ id: "p90", projectNumber: "26090" })], [], TODAY);
  assert.equal(p.attach.length, 1);
  assert.equal(p.suggestions.length, 1);
  assert.equal(p.suggestions[0].e.number, "1601");
});

// ---------- invoices ----------

const inv = (o: Partial<QbInvoiceLite>): QbInvoiceLite => ({ id: "i1", no: "5001", date: "2026-12-05", amount: 5600, balance: 0, customer: "", text: "", ...o });
const quote = (o: Partial<QuoteForBilling>): QuoteForBilling => ({ id: "q1", number: "1600", total: 5600, quoteDate: "2026-12-01", customer: "L. King Company, LLC", billedInvoiceNo: null, projectNumber: "26115", name: "Hot Tap", status: "active", ...o });

test("an invoice billed to the job's number with the quote's amount is recorded", () => {
  const p = planInvoiceRecord([inv({ customer: "26115 - L. King Hot Tap" })], [quote({})]);
  assert.equal(p.recorded.length, 1);
  assert.match(p.recorded[0].why, /billed to job 26115/);
});

test("an invoice whose text names the quote is recorded", () => {
  const p = planInvoiceRecord([inv({ customer: "Someone", text: "as quoted on 12/1/26 quote #1600" })], [quote({ projectNumber: null })]);
  assert.equal(p.recorded.length, 1);
});

test("amount alone is not enough when the same customer has two open quotes of that amount", () => {
  const p = planInvoiceRecord([inv({ customer: "L King Company" })], [quote({ projectNumber: null }), quote({ id: "q2", number: "1601", projectNumber: null })]);
  assert.equal(p.recorded.length, 0);
  assert.equal(p.suggestions.length, 2);
});

test("a one-to-one customer and amount match is recorded; an invoice dated before the quote is not", () => {
  assert.equal(planInvoiceRecord([inv({ customer: "L King Company" })], [quote({ projectNumber: null })]).recorded.length, 1);
  assert.equal(planInvoiceRecord([inv({ customer: "26115 - X", date: "2026-11-01" })], [quote({})]).recorded.length, 0);
});

test("one invoice is never recorded against two quotes, and an invoice already used is skipped", () => {
  const p = planInvoiceRecord([inv({ customer: "26115 - X" })], [quote({}), quote({ id: "q2", number: "1601" })]);
  assert.equal(p.recorded.length, 1);
  const used = planInvoiceRecord([inv({ customer: "26115 - X" })], [quote({ id: "q0", number: "1500", billedInvoiceNo: "5001" }), quote({})]);
  assert.equal(used.recorded.length, 0);
});

test("finished jobs with no invoice are DONE BUT NOT INVOICED", () => {
  const p = planInvoiceRecord([], [quote({ status: "complete" }), quote({ id: "q2", number: "1601", status: "active" }), quote({ id: "q3", number: "1602", status: "billed", billedInvoiceNo: "9" })]);
  assert.deepEqual(p.doneNotInvoiced.map((q) => q.number), ["1600"]);
});
