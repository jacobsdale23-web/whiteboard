"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { importQbQuote, lookupQbQuote } from "./quote-import-actions";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

// Type the QuickBooks quote number, check it's the right one, and it comes onto the bid exactly as quoted.
export default function QbQuotePull({ opportunityId, existingItems }: { opportunityId: string; existingItems: number }) {
  const router = useRouter();
  const [number, setNumber] = useState("");
  const [found, setFound] = useState<{ number: string; customer: string; lines: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  async function find() {
    setMessage(null);
    setFound(null);
    setBusy(true);
    try {
      const res = await lookupQbQuote(opportunityId, number);
      if (res.error) setMessage({ error: true, text: res.error });
      else setFound({ number: res.number!, customer: res.customer!, lines: res.lines!, total: res.total! });
    } catch {
      setMessage({ error: true, text: "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function use() {
    if (!found) return;
    setBusy(true);
    try {
      const res = await importQbQuote(opportunityId, found.number);
      if (res.error) return setMessage({ error: true, text: res.error });
      setMessage({ error: !!res.warning, text: res.warning || `Quote #${found.number} is on the bid: ${res.imported} line${res.imported === 1 ? "" : "s"}, ${money(res.total!)}.` });
      setFound(null);
      setNumber("");
      router.refresh();
    } catch {
      setMessage({ error: true, text: "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, background: "var(--surface-2)", fontSize: "0.85rem" }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
        style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
      >
        <strong>Quoted in QuickBooks?</strong>
        <input
          type="text"
          value={number}
          onChange={(e) => {
            setNumber(e.target.value);
            setFound(null);
          }}
          placeholder="Quote number"
          aria-label="QuickBooks quote number"
          style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 10px", width: 130, color: "var(--ink)", fontFamily: "inherit" }}
        />
        <button type="submit" disabled={busy || !number.trim()} style={btn}>
          {busy && !found ? "Looking…" : "Find quote"}
        </button>
        <span style={{ color: "var(--muted)" }}>Brings in its lines, rates and total exactly as quoted.</span>
      </form>
      {found && (
        <div style={{ marginTop: 10 }}>
          <div>
            Quote #{found.number} · {found.customer} · {found.lines} line{found.lines === 1 ? "" : "s"} · <strong>{money(found.total)}</strong>
          </div>
          {existingItems > 0 && (
            <div style={{ color: "var(--danger)", marginTop: 2 }}>
              This replaces the {existingItems} item{existingItems === 1 ? "" : "s"} already on the bid.
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button type="button" onClick={() => void use()} disabled={busy} style={{ ...btn, background: "var(--rust)", color: "var(--rust-ink)", border: "none" }}>
              {busy ? "Bringing it in…" : "Use this quote"}
            </button>
            <button type="button" onClick={() => setFound(null)} style={btn}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {message && <div style={{ marginTop: 8, color: message.error ? "var(--danger)" : "var(--active, #2e7d32)" }}>{message.text}</div>}
    </div>
  );
}

const btn: React.CSSProperties = { background: "var(--surface)", border: "1px solid var(--border)", color: "var(--ink)", padding: "7px 13px", borderRadius: 6, fontSize: "0.82rem", fontWeight: 600, cursor: "pointer" };
