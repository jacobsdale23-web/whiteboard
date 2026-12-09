"use client";

import { useEffect, useState } from "react";
import { BUILD_ID, reloadForNewVersion } from "@/lib/app-version";

const EVERY = 10 * 60_000;

// Crews leave a job page open on their phone all day. When White Board is updated meanwhile, that page can no
// longer save anything. So whenever the page comes back into view (or every 10 minutes while it is), ask the server
// which version it runs; if it changed, reload right away, before anyone types into an old page.
// A form someone has started typing in is never thrown away: then a banner asks them to refresh instead. The daily
// log form keeps its own copy on the phone (data-draft-kept), so it doesn't hold the reload back.
export default function VersionWatcher() {
  const [outdated, setOutdated] = useState(false);

  useEffect(() => {
    if (BUILD_ID === "dev") return;
    const markTouched = (e: Event) => {
      const form = (e.target as Element | null)?.closest?.("form");
      if (form && !form.hasAttribute("data-draft-kept")) form.setAttribute("data-touched", "");
    };
    let busy = false;
    let last = 0;
    async function check() {
      if (busy || document.visibilityState !== "visible" || Date.now() - last < 30_000) return;
      busy = true;
      last = Date.now();
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        const data = res.ok ? await res.json().catch(() => null) : null;
        const live = typeof data?.build === "string" ? data.build : "";
        if (!live || live === "dev" || live === BUILD_ID) return;
        if (document.querySelector("form[data-touched]")) setOutdated(true);
        else if (!reloadForNewVersion()) setOutdated(true);
      } catch {
        // offline or the server is busy: try again next time
      } finally {
        busy = false;
      }
    }
    const onVisible = () => void check();
    document.addEventListener("input", markTouched, true);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("pageshow", onVisible);
    const timer = window.setInterval(onVisible, EVERY);
    return () => {
      document.removeEventListener("input", markTouched, true);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.clearInterval(timer);
    };
  }, []);

  if (!outdated) return null;
  return (
    <div
      role="alert"
      style={{
        position: "fixed",
        left: 12,
        right: 12,
        bottom: 12,
        zIndex: 1000,
        background: "#0c2140",
        color: "#fff",
        borderRadius: 10,
        padding: "12px 14px",
        display: "flex",
        gap: 12,
        alignItems: "center",
        flexWrap: "wrap",
        boxShadow: "0 6px 24px rgba(0,0,0,0.25)",
        fontSize: "0.88rem",
      }}
    >
      <span style={{ flex: 1, minWidth: 200 }}>
        White Board was just updated. This page needs a refresh before it can save. If you were typing something, copy it first.
      </span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{ background: "#fff", color: "#0c2140", border: "none", borderRadius: 8, padding: "8px 14px", fontWeight: 700, cursor: "pointer" }}
      >
        Refresh
      </button>
    </div>
  );
}
