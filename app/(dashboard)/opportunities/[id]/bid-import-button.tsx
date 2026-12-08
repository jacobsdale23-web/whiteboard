"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { requestBidImportUpload, splitBidImportFile, extractBidImportChunk, saveBidImportItems } from "./bid-import-actions";
import { saveQuoteFromPdf } from "./quote-import-actions";
import { isPriced } from "@/lib/quote-import";

export default function BidImportButton({ opportunityId }: { opportunityId: string }) {
  const router = useRouter();
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState("");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // A large multi-chunk import can take several minutes with no browser
  // network activity to hint it's still running -- warn before an
  // accidental close/refresh discards it (the completed chunks are already
  // real, paid-for API calls; losing them at the last step is a waste).
  useEffect(() => {
    if (!importing) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [importing]);

  async function handleImport(formData: FormData) {
    const file = formData.get("file");
    if (!(file instanceof File) || !file.size) {
      setMessage({ type: "error", text: "Choose a PDF file first." });
      return;
    }
    if (
      !confirm(
        "Extract line items from this PDF with Claude? If it is a priced quote, its lines, rates and total replace the items already on this bid. This uses paid API usage — typically well under $1 for a short form, a few dollars for a long multi-page rate schedule. Large schedules can take several minutes; keep this tab open until it finishes."
      )
    )
      return;

    setMessage(null);
    setImporting(true);
    setProgress("Uploading file…");
    try {
      const uploaded = await requestBidImportUpload(opportunityId, file.name);
      if (uploaded.error || !uploaded.uploadUrl || !uploaded.storageKey) {
        setMessage({ type: "error", text: uploaded.error || "Couldn't start the upload." });
        return;
      }

      const putResult = await fetch(uploaded.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        body: file,
      });
      if (!putResult.ok) {
        setMessage({ type: "error", text: "Upload to storage failed. Please try again." });
        return;
      }

      setProgress("Splitting into chunks…");
      const split = await splitBidImportFile(opportunityId, uploaded.storageKey, file.name);
      if (split.error || !split.chunks) {
        setMessage({ type: "error", text: split.error || "Couldn't process that PDF." });
        return;
      }

      // One server action call per chunk so each chunk's Claude call gets
      // its own Vercel execution window. allSettled (not all) because a
      // chunk can still fail at the network/infra level (e.g. a timeout on
      // an unusually dense chunk) -- that must not wipe out the other
      // chunks' already-extracted items along with it.
      const total = split.chunks.length;
      let done = 0;
      setProgress(`Extracting 0/${total} chunk${total === 1 ? "" : "s"}…`);
      const settled = await Promise.allSettled(
        split.chunks.map((c) =>
          extractBidImportChunk(c.storageKey, c.filename).finally(() => {
            done++;
            setProgress(`Extracting ${done}/${total} chunk${total === 1 ? "" : "s"}…`);
          })
        )
      );
      const outcomes = settled.map((s, i) =>
        s.status === "fulfilled"
          ? s.value
          : { filename: split.chunks![i].filename, error: s.reason instanceof Error ? s.reason.message : "Extraction timed out or failed." }
      );

      const succeeded = outcomes.filter((o) => o.result);
      if (!succeeded.length) {
        setMessage({ type: "error", text: outcomes.map((o) => `${o.filename}: ${o.error}`).join(" | ") });
        return;
      }

      const items = succeeded.flatMap((o) => o.result!.items);
      const notes = succeeded.map((o) => o.result!.notes).filter(Boolean);
      const failures = outcomes.filter((o) => o.error).map((o) => `${o.filename} could not be processed (${o.error}).`);

      setProgress("Saving items…");
      // A priced quote comes in exactly as quoted (rates and total, no markup added); a blank bid form just adds items.
      if (isPriced(items)) {
        if (failures.length) {
          setMessage({ type: "error", text: `Part of that quote couldn't be read, so nothing was changed. ${failures.join(" ")}` });
          return;
        }
        const first = <K extends "quoteNumber" | "expires" | "total" | "tax">(k: K) => succeeded.map((o) => o.result![k]).filter((v) => v != null).pop() ?? null;
        const expires = first("expires") as string | null;
        const quote = await saveQuoteFromPdf(opportunityId, {
          number: first("quoteNumber") as string | null,
          customer: null,
          email: null,
          expires: expires && /^\d{4}-\d{2}-\d{2}$/.test(expires) ? expires : null,
          total: first("total") as number | null,
          tax: first("tax") as number | null,
          lines: items.map((i) => ({ item: i.item, description: i.description, qty: i.qty, rate: i.rate, amount: i.amount })),
        });
        if (quote.error) {
          setMessage({ type: "error", text: quote.error });
          return;
        }
        setMessage({
          type: quote.warning ? "error" : "success",
          text: quote.warning || `Quote is on the bid: ${quote.imported} line${quote.imported === 1 ? "" : "s"}, ${quote.total!.toLocaleString("en-US", { style: "currency", currency: "USD" })}.`,
        });
        formRef.current?.reset();
        router.refresh();
        return;
      }
      const saved = await saveBidImportItems(opportunityId, items);
      if (saved.error) {
        setMessage({ type: "error", text: saved.error });
        return;
      }

      const noteText = [...notes, ...failures].join(" ");
      setMessage({
        type: failures.length ? "error" : "success",
        text: `Imported ${saved.imported} item${saved.imported === 1 ? "" : "s"}.${noteText ? ` Note: ${noteText}` : ""}`,
      });
      formRef.current?.reset();
      // revalidatePath (inside saveBidImportItems) only marks the route's
      // cache stale -- it doesn't by itself re-render this already-loaded
      // page. router.refresh() re-fetches the current route's server data
      // so the new bid items actually show up without a manual reload.
      router.refresh();
    } finally {
      setImporting(false);
      setProgress("");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
      <form ref={formRef} action={handleImport} style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input ref={inputRef} type="file" name="file" accept="application/pdf" required style={{ fontSize: "0.76rem", maxWidth: 150 }} />
        <button type="submit" disabled={importing} style={btnStyle}>
          {importing ? "Importing…" : "Import from PDF"}
        </button>
      </form>
      {importing && (
        <p style={{ fontSize: "0.76rem", maxWidth: 320, textAlign: "right", color: "var(--muted)" }}>
          {progress} Keep this tab open — don&rsquo;t navigate away.
        </p>
      )}
      {message && (
        <p style={{ fontSize: "0.76rem", maxWidth: 320, textAlign: "right", color: message.type === "error" ? "var(--danger)" : "var(--active, #2e7d32)" }}>
          {message.text}
        </p>
      )}
    </div>
  );
}

const btnStyle: React.CSSProperties = { background: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--ink)", padding: "6px 13px", borderRadius: 6, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" };
