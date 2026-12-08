"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { bidItems, estimateDetails, opportunities } from "@/lib/db/schema";
import { getSessionAndProfile } from "@/lib/auth/current-user";
import { canAccessCompany } from "@/lib/auth/company";
import { getConnection, qbConfig, qbQuery, QbError } from "@/lib/quickbooks";
import { fromQbEstimate, quoteToBidItems, type PricedQuote, type QbEstimate } from "@/lib/quote-import";

async function requireAdminOpportunity(opportunityId: string) {
  const current = await getSessionAndProfile();
  if (current?.profile.role !== "admin") throw new Error("Only admins can manage estimates.");
  const opportunity = await db.query.opportunities.findFirst({ where: eq(opportunities.id, opportunityId) });
  if (!opportunity || !(await canAccessCompany(opportunity.companyId))) throw new Error("Opportunity not found.");
  return opportunity;
}

// Replaces the bid's items with the quote's, zeroes every markup so the total is the quote's total, and puts that total
// on the opportunity. Scope, terms and notes already typed on the bid are left alone.
async function applyQuote(opportunityId: string, quote: PricedQuote): Promise<{ imported: number; total: number; warning?: string }> {
  const { items, total, warning } = quoteToBidItems(quote);
  await db.delete(bidItems).where(eq(bidItems.opportunityId, opportunityId));
  for (const [order, item] of items.entries()) {
    await db.insert(bidItems).values({
      id: randomUUID(),
      opportunityId,
      itemNo: item.itemNo,
      category: item.category,
      description: item.description || null,
      qty: item.qty as never,
      unit: item.unit || null,
      unitPrice: item.unitPrice as never,
      order: String(order),
    });
  }
  const values = {
    overheadPercent: 0 as never,
    profitPercent: 0 as never,
    contingencyPercent: 0 as never,
    salesTaxPercent: 0 as never,
    bondInsuranceCost: 0 as never,
    ...(quote.number ? { bidNumber: quote.number } : {}),
    ...(quote.expires ? { bidValidUntil: quote.expires } : {}),
    ...(quote.email ? { contactEmail: quote.email } : {}),
    updatedAt: new Date(),
  };
  await db.insert(estimateDetails).values({ opportunityId, ...values }).onConflictDoUpdate({ target: estimateDetails.opportunityId, set: values });
  await db.update(opportunities).set({ bidValue: total as never }).where(eq(opportunities.id, opportunityId));
  revalidatePath(`/opportunities/${opportunityId}`);
  revalidatePath("/opportunities");
  return { imported: items.length, total, warning };
}

// Used by the PDF import when what was uploaded turns out to be a priced quote.
export async function saveQuoteFromPdf(opportunityId: string, quote: PricedQuote): Promise<{ error?: string; imported?: number; total?: number; warning?: string }> {
  await requireAdminOpportunity(opportunityId);
  if (!quote.lines.length) return { error: "Couldn't find any lines on that quote." };
  return applyQuote(opportunityId, quote);
}

async function findQbQuote(companyId: string, number: string): Promise<PricedQuote | { error: string }> {
  const doc = number.trim().replace(/^#/, "");
  if (!/^[A-Za-z0-9-]{1,21}$/.test(doc)) return { error: "Type the QuickBooks quote number, for example 1661." };
  if (!qbConfig().configured || !(await getConnection(companyId))) return { error: "QuickBooks isn't connected for this company. Upload the quote's PDF instead." };
  try {
    const found = await qbQuery<QbEstimate>(companyId, `select * from Estimate where DocNumber = '${doc}'`, "Estimate");
    if (!found.length) return { error: `QuickBooks has no quote number ${doc}.` };
    return fromQbEstimate(found[0]);
  } catch (e) {
    return { error: e instanceof QbError ? e.message : "Couldn't reach QuickBooks. Try again, or upload the quote's PDF." };
  }
}

// Step 1: show what was found, so a mistyped number can't overwrite the bid.
export async function lookupQbQuote(opportunityId: string, number: string): Promise<{ error?: string; number?: string; customer?: string; lines?: number; total?: number }> {
  const opportunity = await requireAdminOpportunity(opportunityId);
  const quote = await findQbQuote(opportunity.companyId, number);
  if ("error" in quote) return { error: quote.error };
  return { number: quote.number || number, customer: quote.customer || "", lines: quote.lines.length, total: quote.total ?? 0 };
}

// Step 2: bring it in (read again from QuickBooks, not from the browser).
export async function importQbQuote(opportunityId: string, number: string): Promise<{ error?: string; imported?: number; total?: number; warning?: string }> {
  const opportunity = await requireAdminOpportunity(opportunityId);
  const quote = await findQbQuote(opportunity.companyId, number);
  if ("error" in quote) return { error: quote.error };
  if (!quote.lines.length) return { error: "That quote has no lines." };
  return applyQuote(opportunityId, quote);
}
