// Turning a priced quote (read from QuickBooks, or from its PDF) into a bid's items exactly as it was worked up: same
// lines, quantities, rates and total, with no overhead, profit or contingency added on top. Pure.

export type QuoteLine = {
  item: string | null; // QuickBooks product / service name
  description: string;
  qty: number | null;
  rate: number | null;
  amount: number | null;
};

export type PricedQuote = {
  number: string | null;
  customer: string | null;
  email: string | null;
  expires: string | null; // YYYY-MM-DD
  total: number | null; // the quote's own grand total, tax included
  tax: number | null;
  lines: QuoteLine[];
};

export type QuoteBidItem = { itemNo: string; category: string; description: string; qty: number; unit: string; unitPrice: number };

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

// A quote has prices; an owner's blank bid form does not.
export const isPriced = (lines: { rate?: number | null; amount?: number | null }[]) => lines.some((l) => (l.rate ?? 0) !== 0 || (l.amount ?? 0) !== 0);

export function quoteToBidItems(q: PricedQuote): { items: QuoteBidItem[]; total: number; warning?: string } {
  const items = q.lines.map((l, i) => {
    const qty = l.qty ?? 1;
    const amount = l.amount ?? round(qty * (l.rate ?? 0));
    // Keep the quoted rate; if rate x quantity doesn't give the line's amount, the amount wins.
    const unitPrice = l.rate != null && Math.abs(round(qty * l.rate) - amount) < 0.005 ? l.rate : qty ? round(amount / qty, 6) : 0;
    return { itemNo: String(i + 1), category: l.item?.trim() || "Subcontractor / Other", description: l.description.trim(), qty, unit: "", unitPrice };
  });
  const tax = round(q.tax ?? 0);
  if (tax) items.push({ itemNo: String(items.length + 1), category: "Sales Tax", description: "Sales tax", qty: 1, unit: "", unitPrice: tax });
  const total = round(items.reduce((s, i) => s + i.qty * i.unitPrice, 0));
  const warning = q.total != null && Math.abs(total - q.total) > 0.01 ? `The lines add up to $${total.toFixed(2)} but the quote's total says $${q.total.toFixed(2)}. Check the items against the quote.` : undefined;
  return { items, total, warning };
}

// ---------- QuickBooks estimate -> PricedQuote ----------

export type QbEstimateLine = {
  DetailType?: string;
  Description?: string;
  Amount?: number;
  SalesItemLineDetail?: { ItemRef?: { name?: string }; Qty?: number; UnitPrice?: number };
  GroupLineDetail?: { Line?: QbEstimateLine[] };
};

export type QbEstimate = {
  Id: string;
  DocNumber?: string;
  TotalAmt?: number;
  ExpirationDate?: string;
  CustomerRef?: { name?: string };
  BillEmail?: { Address?: string };
  TxnTaxDetail?: { TotalTax?: number };
  Line?: QbEstimateLine[];
};

export function fromQbEstimate(e: QbEstimate): PricedQuote {
  const lines: QuoteLine[] = [];
  const walk = (list: QbEstimateLine[]) => {
    for (const l of list) {
      if (l.DetailType === "GroupLineDetail") walk(l.GroupLineDetail?.Line || []);
      else if (l.DetailType === "SalesItemLineDetail") {
        const d = l.SalesItemLineDetail || {};
        lines.push({ item: d.ItemRef?.name || null, description: l.Description || "", qty: d.Qty ?? null, rate: d.UnitPrice ?? null, amount: l.Amount ?? null });
      } else if (l.DetailType === "DiscountLineDetail" && l.Amount) {
        lines.push({ item: "Discount", description: l.Description || "Discount", qty: 1, rate: -l.Amount, amount: -l.Amount });
      } else if (l.DetailType === "DescriptionOnly" && l.Description) {
        lines.push({ item: "Note", description: l.Description, qty: 0, rate: 0, amount: 0 });
      }
    }
  };
  walk(e.Line || []);
  return {
    number: e.DocNumber || null,
    customer: e.CustomerRef?.name || null,
    email: e.BillEmail?.Address || null,
    expires: e.ExpirationDate || null,
    total: e.TotalAmt ?? null,
    tax: e.TxnTaxDetail?.TotalTax ?? null,
    lines,
  };
}
