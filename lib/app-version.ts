import { unstable_isUnrecognizedActionError } from "next/navigation";

// When White Board is updated (a new Vercel deployment) while someone has a page open, that page still holds the
// old build's Server Action IDs. Every save from it is rejected ("Failed to find Server Action") until the page is
// reloaded. These helpers spot that case so forms can say so, and VersionWatcher reloads phones before it happens.

export const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID || "dev";

export const STALE_VERSION_MESSAGE = "White Board was just updated. Refresh the page (pull down, or tap reload), then try again.";

export function isStaleVersionError(e: unknown): boolean {
  if (unstable_isUnrecognizedActionError(e)) return true;
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return /was not found on the server|failed-to-find-server-action|older or newer deployment/i.test(m);
}

// The message for a failed save: the update notice when that is the cause, else the form's own fallback.
export function saveErrorMessage(e: unknown, fallback: string): string {
  return isStaleVersionError(e) ? STALE_VERSION_MESSAGE : fallback;
}

// Same, for forms that show the server's own error text.
export function saveErrorText(e: unknown, fallback: string): string {
  if (isStaleVersionError(e)) return STALE_VERSION_MESSAGE;
  return e instanceof Error && e.message ? e.message : fallback;
}

// Reload, but never more than once a minute (so a mismatch that a reload can't fix never loops).
export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem("wb-version-reload") || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem("wb-version-reload", String(Date.now()));
  } catch {
    // storage blocked: reload anyway
  }
  window.location.reload();
  return true;
}
