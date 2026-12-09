"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { addLog, deleteLog, updateLog } from "./actions";
import CollapsibleCard from "./collapsible-card";
import { improveDescription } from "./ai-actions";
import { discardLogPhoto, getLogPhotoUrls, requestLogPhotoUpload } from "./log-photo-actions";
import { shrinkPhoto } from "@/lib/shrink-photo";
import { MAX_LOG_PHOTOS } from "@/lib/log-photos";

import { POSITIONS } from "@/lib/positions";
import { byItemNo, fmtQty } from "@/lib/production";
import { isStaleVersionError, reloadForNewVersion, STALE_VERSION_MESSAGE } from "@/lib/app-version";

type LogEntry = {
  id: string;
  date: string;
  leakNumber: string;
  foreman: string | null;
  lineItem: string | null;
  quantities: { itemNo: string; qty: number }[] | null;
  scopeChange: boolean;
  crew: { name: string; position: string; hours: number }[] | null;
  description: string | null;
  address: string | null;
  taskNumber: string | null;
  locusviewNumber: string | null;
  photos?: { key: string; caption: string }[] | null;
  editedAt: Date | null;
  editedBy: string | null;
};
type LineItem = { itemNo: string; description: string | null; unit: string | null };
// `task`: the task request a leak number belongs to, on a job that holds several (none = offered under every task).
type Choice = { value: string; label: string; task?: string | null };
type CrewRow = { key: number; name: string; position: string; hours: string };
type QtyRow = { key: number; itemNo: string; qty: string };
type PhotoDraft = { key: string; caption: string; previewUrl?: string; isNew?: boolean };

const today = () => new Date().toISOString().slice(0, 10);
const localDay = () => new Date().toLocaleDateString("en-CA"); // the crew's own calendar day, not UTC
const NO_TASK = "__none__";

// A log being filled in, kept on the phone as it is typed. If White Board is updated while the form is open, the save
// fails until the page reloads; the form then reloads itself and this puts everything back. Also covers a phone
// that closed the page by accident. One per job; cleared when the log is saved, cancelled or discarded.
type LogDraft = {
  savedAt: number;
  reloaded?: boolean; // the page reloaded itself for an update: reopen the form straight away
  editingId: string | null; // fixing a saved log, or null for a new one
  date: string;
  leakNumber: string;
  taskNumber: string;
  foreman: string;
  locusviewNumber: string;
  address: string;
  lineItem: string;
  scopeChange: boolean;
  description: string;
  crew: { name: string; position: string; hours: string }[];
  quantities: { itemNo: string; qty: string }[];
  photos: { key: string; caption: string; isNew?: boolean }[];
};
const DRAFT_DAYS = 7;
const draftKey = (projectId: string) => `wb-log-draft-${projectId}`;
function readDraft(projectId: string): LogDraft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(projectId)) || "null");
    if (!d || typeof d.savedAt !== "number" || Date.now() - d.savedAt > DRAFT_DAYS * 86_400_000) return null;
    return d as LogDraft;
  } catch {
    return null;
  }
}
function writeDraft(projectId: string, d: LogDraft) {
  try {
    localStorage.setItem(draftKey(projectId), JSON.stringify(d));
  } catch {
    // storage full or blocked: the form still works, just without a kept copy
  }
}
function clearDraft(projectId: string) {
  try {
    localStorage.removeItem(draftKey(projectId));
  } catch {
    // nothing kept
  }
}

function PickOrAdd({
  name,
  options,
  noneLabel,
  noneValue,
  newPlaceholder,
  initial,
  newFirst = false,
}: {
  name: string;
  options: Choice[];
  noneLabel: string;
  noneValue: string;
  newPlaceholder: string;
  initial?: string;
  // "+ Add new…" at the top of the list instead of the bottom, so a long list needn't be scrolled to add one.
  newFirst?: boolean;
}) {
  const [value, setValue] = useState(initial ?? noneValue);
  // Editing an old log: keep its value selectable even if it isn't in the saved list.
  const all = initial && initial !== noneValue && !options.some((o) => o.value === initial) ? [{ value: initial, label: initial }, ...options] : options;
  return (
    <>
      <select name={name} value={value} onChange={(e) => setValue(e.target.value)} style={inputStyle}>
        {newFirst && <option value="__new__">+ Add new…</option>}
        <option value={noneValue}>{noneLabel}</option>
        {all.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {!newFirst && <option value="__new__">+ Add new…</option>}
      </select>
      {value === "__new__" && (
        <input type="text" name={`${name}New`} required placeholder={newPlaceholder} style={{ ...inputStyle, marginTop: 6 }} />
      )}
    </>
  );
}

function LogForm({
  projectId,
  initial,
  lineItems,
  leakNumbers,
  taskNumbers,
  lockedTask,
  defaultTask,
  people,
  usualCrews,
  production,
  billedThrough,
  hasQuote,
  onDone,
}: {
  projectId: string;
  initial?: LogEntry;
  lineItems: LineItem[];
  leakNumbers: Choice[];
  taskNumbers: string[];
  // A foreman who already picked their task request: it is fixed for the new log.
  lockedTask?: string;
  // The task request being worked on (an admin's filter): preselected, not fixed.
  defaultTask?: string;
  people: string[];
  usualCrews: Record<string, string[]>;
  production: boolean;
  billedThrough: string | null;
  hasQuote: boolean;
  onDone: () => void;
}) {
  const editing = !!initial;
  // What was typed into this same form before (kept on the phone): picks up where they left off.
  // The form only ever mounts in the browser (after a tap or a reload), so reading storage here is safe.
  const [prefill] = useState<LogDraft | null>(() => {
    const d = readDraft(projectId);
    return d && (d.editingId ?? null) === (initial?.id ?? null) ? d : null;
  });
  // Leak numbers for this task request (plus ones not tied to any task); everything when no task is in play.
  const activeTask = (prefill?.taskNumber || undefined) ?? (initial ? initial.taskNumber || undefined : lockedTask ?? defaultTask);
  const leakChoices = activeTask ? leakNumbers.filter((l) => !l.task || l.task === activeTask) : leakNumbers;
  const listId = useId();
  const [date, setDate] = useState(prefill?.date || initial?.date || today());
  const [qtyRows, setQtyRows] = useState<QtyRow[]>(
    prefill
      ? prefill.quantities.map((q, i) => ({ key: i, itemNo: q.itemNo, qty: q.qty }))
      : (initial?.quantities || []).map((q, i) => ({ key: i, itemNo: q.itemNo, qty: String(q.qty) }))
  );
  const sortedItems = lineItems.slice().sort((a, b) => byItemNo(a.itemNo, b.itemNo));
  const itemLabel = (li: LineItem) => `${li.itemNo} — ${li.description || ""}${li.unit ? ` (${li.unit})` : ""}`;
  const [foreman, setForeman] = useState(prefill?.foreman ?? initial?.foreman ?? "");
  const [crewRows, setCrewRows] = useState<CrewRow[]>(
    prefill?.crew.length
      ? prefill.crew.map((c, i) => ({ key: i, name: c.name, position: c.position || "Operator", hours: c.hours }))
      : initial?.crew?.length
        ? initial.crew.map((c, i) => ({ key: i, name: c.name, position: c.position || "Operator", hours: String(c.hours) }))
        : [{ key: 0, name: "", position: "Operator", hours: "" }]
  );
  const [description, setDescription] = useState(prefill?.description ?? initial?.description ?? "");
  const [suggestion, setSuggestion] = useState("");
  const [improving, setImproving] = useState(false);
  const [aiError, setAiError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const usual = usualCrews[foreman.trim().toLowerCase()] || [];

  // Pictures: taken with the phone's camera or chosen from its photos, shrunk, then sent straight to storage.
  const [photos, setPhotos] = useState<PhotoDraft[]>(
    prefill ? prefill.photos.map((p) => ({ key: p.key, caption: p.caption, isNew: p.isNew })) : (initial?.photos || []).map((p) => ({ key: p.key, caption: p.caption }))
  );
  const [photoBusy, setPhotoBusy] = useState("");
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const initialId = initial?.id;
  const hadPhotos = !!initial?.photos?.length;

  // Keep a copy of the form on the phone as it is filled in. Read from the form itself, so it is always current.
  const formRef = useRef<HTMLFormElement>(null);
  const [touched, setTouched] = useState(!!prefill);
  const savedKeys = new Set((initial?.photos || []).map((p) => p.key));
  function keepDraft(extra: Partial<LogDraft> = {}) {
    const form = formRef.current;
    if (!form) return;
    const fd = new FormData(form);
    const str = (n: string) => String(fd.get(n) || "");
    const pick = (n: string) => (str(n) === "__new__" ? str(`${n}New`) : str(n));
    const all = (n: string) => fd.getAll(n).map(String);
    const [names, positions, hrs] = [all("crewName"), all("crewPosition"), all("crewHours")];
    const [items, qtys] = [all("qtyItem"), all("qtyValue")];
    let kept: { key: string; caption: string }[] = [];
    try {
      kept = JSON.parse(str("photos") || "[]");
    } catch {
      kept = [];
    }
    writeDraft(projectId, {
      savedAt: Date.now(),
      editingId: initial?.id ?? null,
      date: str("date"),
      leakNumber: pick("leakNumber") || "N/A",
      taskNumber: pick("taskNumber"),
      foreman: str("foreman"),
      locusviewNumber: str("locusviewNumber"),
      address: str("address"),
      lineItem: str("lineItem"),
      scopeChange: fd.get("scopeChange") === "on",
      description: str("description"),
      crew: names.map((name, i) => ({ name, position: positions[i] || "Operator", hours: hrs[i] || "" })),
      quantities: items.map((itemNo, i) => ({ itemNo, qty: qtys[i] || "" })),
      photos: kept.map((p) => ({ key: p.key, caption: p.caption, isNew: !savedKeys.has(p.key) })),
      ...extra,
    });
  }
  // Rows and photos added with buttons (no typing) are kept too, once the form has been used.
  useEffect(() => {
    if (touched) keepDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touched, crewRows, qtyRows, photos]);
  // Saved pictures come back as links so they can be seen (and removed) while editing.
  useEffect(() => {
    if (!initialId || !hadPhotos) return;
    let alive = true;
    getLogPhotoUrls(projectId, initialId).then((res) => {
      if (!alive || !res.photos) return;
      const urls = new Map(res.photos.map((p) => [p.key, p.url]));
      setPhotos((cur) => cur.map((p) => ({ ...p, previewUrl: p.previewUrl || urls.get(p.key) })));
    });
    return () => {
      alive = false;
    };
  }, [initialId, hadPhotos, projectId]);

  async function addPhoto(file: File | undefined) {
    if (!file) return;
    setError("");
    if (photos.length >= MAX_LOG_PHOTOS) return setError(`You can add up to ${MAX_LOG_PHOTOS} photos.`);
    setPhotoBusy("Uploading photo…");
    try {
      const blob = await shrinkPhoto(file);
      const req = await requestLogPhotoUpload(projectId, blob.type || "image/jpeg");
      if (req.error || !req.uploadUrl || !req.storageKey) return setError(req.error || "Couldn't start the upload.");
      const put = await fetch(req.uploadUrl, { method: "PUT", headers: { "Content-Type": blob.type || "image/jpeg" }, body: blob });
      if (!put.ok) return setError("The photo upload failed. Please try again.");
      setPhotos((p) => [...p, { key: req.storageKey!, caption: "", previewUrl: URL.createObjectURL(blob), isNew: true }]);
    } catch {
      setError("Couldn't upload that photo. Please try again.");
    } finally {
      setPhotoBusy("");
      if (cameraRef.current) cameraRef.current.value = "";
      if (libraryRef.current) libraryRef.current.value = "";
    }
  }

  // Removing a picture that was already saved only takes effect when the log is saved; a brand-new one is deleted now.
  function removePhoto(key: string) {
    const gone = photos.find((p) => p.key === key);
    if (gone?.isNew) void discardLogPhoto(projectId, key);
    setPhotos((p) => p.filter((x) => x.key !== key));
  }

  function cancel() {
    photos.filter((p) => p.isNew).forEach((p) => void discardLogPhoto(projectId, p.key));
    clearDraft(projectId);
    onDone();
  }

  async function improve() {
    setAiError("");
    setSuggestion("");
    setImproving(true);
    try {
      const res = await improveDescription(projectId, description);
      if (res.error) setAiError(res.error);
      else if (res.improved) setSuggestion(res.improved);
    } catch {
      setAiError("The AI helper isn't available right now. You can still submit your description as written.");
    } finally {
      setImproving(false);
    }
  }

  function useSuggestion() {
    setDescription(suggestion);
    setSuggestion("");
    descRef.current?.setCustomValidity("");
  }

  // Suggests this foreman's usual crew; anyone can still be removed, renamed or added.
  function addUsualCrew() {
    setCrewRows((rows) => {
      const kept = rows.filter((r) => r.name.trim());
      const have = new Set(kept.map((r) => r.name.trim().toLowerCase()));
      let next = Math.max(0, ...rows.map((r) => r.key)) + 1;
      const added = usual.filter((n) => !have.has(n.toLowerCase())).map((n) => ({ key: next++, name: n, position: "Operator", hours: "" }));
      const all = [...kept, ...added];
      return all.length ? all : [{ key: next, name: "", position: "Operator", hours: "" }];
    });
  }

  async function submit(fd: FormData) {
    setError("");
    setSaving(true);
    try {
      if (editing) {
        const res = await updateLog(projectId, initial!.id, fd);
        if (res.error) return setError(res.error);
      } else {
        const res = await addLog(projectId, fd);
        if (res.error) return setError(res.error);
      }
      clearDraft(projectId);
      onDone();
    } catch (e) {
      if (isStaleVersionError(e)) {
        // This page is from before an update and can't save until it reloads. Keep what was typed, reload, and the
        // form comes back filled in.
        keepDraft({ reloaded: true });
        setError(`White Board was just updated. Reloading the page; what you typed is kept, so just press ${editing ? "Save Changes" : "Add"} again.`);
        window.setTimeout(() => {
          if (!reloadForNewVersion()) setError(STALE_VERSION_MESSAGE + " What you typed is kept on this phone.");
        }, 1500);
        return;
      }
      setError("Couldn't save that. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const patchRow = (key: number, patch: Partial<CrewRow>) => setCrewRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <form
      ref={formRef}
      action={submit}
      data-draft-kept=""
      onInput={() => {
        setTouched(true);
        keepDraft();
      }}
      onChange={() => keepDraft()}
      style={{ marginBottom: 18, borderBottom: "1px solid var(--border)", paddingBottom: 16 }}
    >
      {editing && (
        <p style={{ fontSize: "0.82rem", color: "var(--muted)", marginBottom: 12 }}>
          Fixing a mistake on this log. It will be marked as edited. Weekly T&amp;M invoices that were already generated won&apos;t change.
        </p>
      )}
      <Field label="Date">
        <input type="date" name="date" required style={inputStyle} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Leak Number">
        <PickOrAdd name="leakNumber" newFirst options={leakChoices} noneLabel="N/A" noneValue="N/A" newPlaceholder="New leak number" initial={prefill ? prefill.leakNumber : initial?.leakNumber} />
      </Field>
      <datalist id={listId}>
        {people.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <Field label="Foreman">
        <input
          type="text"
          name="foreman"
          list={listId}
          autoComplete="off"
          placeholder="Pick a name or type a new one"
          required
          value={foreman}
          onChange={(e) => setForeman(e.target.value)}
          style={inputStyle}
        />
      </Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Task / Project Number">
          {lockedTask && !initial ? (
            <>
              <input type="hidden" name="taskNumber" value={lockedTask} />
              <input type="text" value={lockedTask} readOnly aria-label="Task request" style={{ ...inputStyle, background: "var(--surface-2)" }} />
            </>
          ) : (
            <PickOrAdd
              name="taskNumber"
              newFirst
              options={taskNumbers.map((t) => ({ value: t, label: t }))}
              noneLabel="— None —"
              noneValue=""
              newPlaceholder="New task number, e.g. 070.58526"
              initial={prefill ? prefill.taskNumber || undefined : initial ? initial.taskNumber || undefined : defaultTask ?? (taskNumbers.length === 1 ? taskNumbers[0] : undefined)}
            />
          )}
        </Field>
        <Field label="Locusview Number">
          <input type="text" name="locusviewNumber" style={inputStyle} defaultValue={prefill?.locusviewNumber ?? initial?.locusviewNumber ?? ""} />
        </Field>
      </div>
      <Field label="Address">
        <input type="text" name="address" placeholder="Job site address" style={inputStyle} defaultValue={prefill?.address ?? initial?.address ?? ""} />
      </Field>
      {/* Jobs with production quantities record line items below; the single pick stays only on logs that already used it. */}
      {(!production || initial?.lineItem || prefill?.lineItem) && (
        <Field label="Line Item">
          <select name="lineItem" style={inputStyle} defaultValue={prefill?.lineItem ?? initial?.lineItem ?? ""}>
            <option value="">— No line item —</option>
            {initial?.lineItem && !lineItems.some((li) => li.itemNo === initial.lineItem) && <option value={initial.lineItem}>{initial.lineItem}</option>}
            {sortedItems.map((li) => (
              <option key={li.itemNo} value={li.itemNo}>
                {li.itemNo} — {li.description}
              </option>
            ))}
          </select>
        </Field>
      )}

      {production && (
        <div style={{ marginBottom: 14, border: "1px solid var(--border)", borderRadius: 8, padding: "12px 12px 4px", background: "var(--surface-2)" }}>
          <label style={labelStyle}>Work installed today</label>
          <p style={{ fontSize: "0.78rem", color: "var(--muted)", margin: "0 0 10px" }}>
            Add each line item you worked on and how many you installed. You can add as many line items as you did today; leave it empty if nothing was installed.
          </p>
          {qtyRows.map((row) => {
            const li = lineItems.find((x) => x.itemNo === row.itemNo);
            const taken = new Set(qtyRows.filter((r) => r.key !== row.key).map((r) => r.itemNo));
            return (
              <div key={row.key} style={{ display: "grid", gridTemplateColumns: "1fr 110px auto", gap: 8, marginBottom: 8, alignItems: "center" }}>
                <select
                  name="qtyItem"
                  value={row.itemNo}
                  onChange={(e) => setQtyRows((rows) => rows.map((r) => (r.key === row.key ? { ...r, itemNo: e.target.value } : r)))}
                  style={inputStyle}
                  required
                >
                  <option value="">Pick a line item…</option>
                  {row.itemNo && !li && <option value={row.itemNo}>{row.itemNo}</option>}
                  {sortedItems.map((x) => (
                    <option key={x.itemNo} value={x.itemNo} disabled={taken.has(x.itemNo)}>
                      {itemLabel(x)}
                    </option>
                  ))}
                </select>
                <div style={{ position: "relative" }}>
                  <input
                    type="number"
                    name="qtyValue"
                    placeholder={li?.unit || "Qty"}
                    min="0"
                    step="any"
                    inputMode="decimal"
                    required
                    value={row.qty}
                    onChange={(e) => setQtyRows((rows) => rows.map((r) => (r.key === row.key ? { ...r, qty: e.target.value } : r)))}
                    style={inputStyle}
                    aria-label={`Quantity installed${li?.unit ? ` (${li.unit})` : ""}`}
                  />
                </div>
                <button type="button" onClick={() => setQtyRows((rows) => rows.filter((r) => r.key !== row.key))} style={deleteBtnStyle} title="Remove this line item">
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => setQtyRows((rows) => [...rows, { key: Math.max(-1, ...rows.map((r) => r.key)) + 1, itemNo: "", qty: "" }])}
            style={{ ...addBtnStyle, marginBottom: 10 }}
          >
            + Add line item
          </button>
          {billedThrough && date <= billedThrough && qtyRows.length > 0 && (
            <p style={{ fontSize: "0.76rem", color: "var(--danger)", margin: "0 0 10px" }}>
              A pay application already includes work through {billedThrough}. Quantities saved for this date won&apos;t change that pay application; tell the office.
            </p>
          )}
        </div>
      )}

      <label style={labelStyle}>Crew</label>
      {usual.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <button type="button" onClick={addUsualCrew} style={addBtnStyle}>
            + Add usual crew ({usual.length})
          </button>
          <span style={{ fontSize: "0.74rem", color: "var(--muted)", marginLeft: 8 }}>You can change anyone.</span>
        </div>
      )}
      {crewRows.map((row) => (
        <div key={row.key} style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 0.7fr auto", gap: 8, marginBottom: 8 }}>
          <input
            type="text"
            name="crewName"
            list={listId}
            autoComplete="off"
            placeholder="Pick or type a name"
            required
            value={row.name}
            onChange={(e) => patchRow(row.key, { name: e.target.value })}
            style={inputStyle}
          />
          <select name="crewPosition" value={row.position} onChange={(e) => patchRow(row.key, { position: e.target.value })} style={inputStyle}>
            {!POSITIONS.includes(row.position) && <option value={row.position}>{row.position}</option>}
            {POSITIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <input
            type="number"
            name="crewHours"
            placeholder="Hours"
            min="0"
            step="any"
            inputMode="decimal"
            required
            value={row.hours}
            onChange={(e) => patchRow(row.key, { hours: e.target.value })}
            style={inputStyle}
          />
          <button
            type="button"
            onClick={() => setCrewRows((rows) => (rows.length > 1 ? rows.filter((r) => r.key !== row.key) : rows))}
            style={{ ...deleteBtnStyle, justifySelf: "center" }}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => setCrewRows((rows) => [...rows, { key: Math.max(0, ...rows.map((r) => r.key)) + 1, name: "", position: "Operator", hours: "" }])}
        style={{ ...addBtnStyle, marginBottom: 14 }}
      >
        + Add Crew Member
      </button>

      {(hasQuote || initial?.scopeChange || prefill?.scopeChange) && (
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 14, fontSize: "0.85rem", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", background: "var(--surface-2)" }}>
          <input type="checkbox" name="scopeChange" defaultChecked={prefill ? prefill.scopeChange : !!initial?.scopeChange} style={{ marginTop: 3 }} />
          <span>
            <strong>This work is different from the quote.</strong> Check this if there was extra work, a change to what was quoted, or something quoted that wasn&apos;t done, and explain below. Leave it unchecked if it went as quoted.
          </span>
        </label>
      )}

      <Field label="Description of Work">
        <textarea
          ref={descRef}
          name="description"
          rows={4}
          required
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            e.currentTarget.setCustomValidity(e.currentTarget.value.trim() ? "" : "Please fill out this field.");
          }}
          style={{ ...inputStyle, resize: "vertical" }}
        />
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={improve} disabled={improving} style={addBtnStyle}>
            {improving ? "Improving…" : "✨ Improve with AI"}
          </button>
          <span style={{ fontSize: "0.74rem", color: "var(--muted)" }}>
            Fixes spelling and grammar and makes it sound professional. You review it before using it.
          </span>
        </div>
        {aiError && <p style={{ color: "var(--danger)", fontSize: "0.82rem", marginTop: 6 }}>{aiError}</p>}
        {suggestion && (
          <div style={{ marginTop: 10, border: "1px solid var(--active)", background: "var(--active-bg)", borderRadius: 8, padding: 12 }}>
            <div style={{ fontSize: "0.7rem", fontWeight: 700, textTransform: "uppercase", color: "var(--active)", marginBottom: 6 }}>
              Suggested version
            </div>
            <div style={{ fontSize: "0.88rem", whiteSpace: "pre-wrap", marginBottom: 10 }}>{suggestion}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={useSuggestion} style={primaryBtnStyle}>
                Use this version
              </button>
              <button type="button" onClick={() => setSuggestion("")} style={secondaryBtnStyle}>
                Keep mine
              </button>
            </div>
          </div>
        )}
      </Field>

      <label style={labelStyle}>
        Photos ({photos.length}/{MAX_LOG_PHOTOS})
      </label>
      <input type="hidden" name="photos" value={JSON.stringify(photos.map((p) => ({ key: p.key, caption: p.caption })))} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" aria-label="Take a photo" style={{ display: "none" }} onChange={(e) => void addPhoto(e.target.files?.[0])} />
      <input ref={libraryRef} type="file" accept="image/*" aria-label="Choose a photo" style={{ display: "none" }} onChange={(e) => void addPhoto(e.target.files?.[0])} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <button type="button" disabled={!!photoBusy || photos.length >= MAX_LOG_PHOTOS} onClick={() => cameraRef.current?.click()} style={addBtnStyle}>
          📷 Take photo
        </button>
        <button type="button" disabled={!!photoBusy || photos.length >= MAX_LOG_PHOTOS} onClick={() => libraryRef.current?.click()} style={addBtnStyle}>
          Choose from phone
        </button>
        {photoBusy && <span style={{ fontSize: "0.8rem", color: "var(--muted)", alignSelf: "center" }}>{photoBusy}</span>}
      </div>
      {photos.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10, marginBottom: 14 }}>
          {photos.map((p, i) => (
            <div key={p.key} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8, background: "var(--bg)" }}>
              {p.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.previewUrl} alt={`Photo ${i + 1}`} style={{ width: "100%", height: 100, objectFit: "cover", borderRadius: 6 }} />
              ) : (
                <div style={{ height: 100, display: "grid", placeItems: "center", color: "var(--muted)", fontSize: "0.78rem" }}>{p.isNew ? "📷 Photo kept" : "Loading…"}</div>
              )}
              <input
                type="text"
                value={p.caption}
                placeholder="Caption (optional)"
                onChange={(e) => setPhotos((cur) => cur.map((x) => (x.key === p.key ? { ...x, caption: e.target.value } : x)))}
                style={{ ...inputStyle, marginTop: 6 }}
              />
              <button type="button" onClick={() => removePhoto(p.key)} style={{ background: "none", border: "none", color: "var(--danger)", fontSize: "0.76rem", cursor: "pointer", padding: "4px 0 0" }}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {error && <p style={{ color: "var(--danger)", fontSize: "0.85rem", marginBottom: 10 }}>{error}</p>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
        <button type="button" onClick={cancel} style={secondaryBtnStyle}>
          Cancel
        </button>
        <button type="submit" disabled={saving || !!photoBusy} style={primaryBtnStyle}>
          {saving ? "Saving…" : editing ? "Save Changes" : "Add"}
        </button>
      </div>
    </form>
  );
}

export default function LogSection({
  projectId,
  logs,
  lineItems,
  leakNumbers,
  taskNumbers,
  closedTaskNumbers,
  multiTask,
  people,
  usualCrews,
  isAdmin,
  production,
  billedThrough,
  hasQuote,
  readOnly = false,
}: {
  projectId: string;
  logs: LogEntry[];
  lineItems: LineItem[];
  leakNumbers: Choice[];
  // Open task requests (offered in the form), and finished ones (kept for the office's filter).
  taskNumbers: string[];
  closedTaskNumbers: string[];
  // The job holds several task requests: foremen pick one before they see any logs; the office gets a filter.
  multiTask: boolean;
  people: string[];
  usualCrews: Record<string, string[]>;
  isAdmin: boolean;
  // Unit-price job with a line-item list: the form records quantities installed per line item.
  production: boolean;
  // Last day already included in a pay application built from the logs, if any.
  billedThrough: string | null;
  // The job has a quote attached, so each log says whether the work matched it.
  hasQuote: boolean;
  readOnly?: boolean;
}) {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [, startTransition] = useTransition();

  // Task requests: a foreman picks the one they work under today and sees only its logs; the office can filter.
  const pickMode = multiTask && !isAdmin;
  const taskKey = `wb-task-${projectId}`;
  const [task, setTask] = useState(""); // "" = none picked (foreman) / all (office); NO_TASK = logs with no task number
  const [taskLoaded, setTaskLoaded] = useState(false);
  const [typedTask, setTypedTask] = useState("");
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(taskKey) || "null");
      if (pickMode && saved && saved.day === localDay() && typeof saved.task === "string") setTask(saved.task);
    } catch {
      // storage blocked: they just pick again
    }
    setTaskLoaded(true);
  }, [taskKey, pickMode]);
  function chooseTask(t: string) {
    setTask(t);
    setShowForm(false);
    setEditingId(null);
    setSelected([]);
    if (pickMode) {
      try {
        localStorage.setItem(taskKey, JSON.stringify({ task: t, day: localDay() }));
      } catch {
        // not remembered, still works
      }
    }
  }
  // A log kept on this phone from before: reopen it straight away after an update reload, otherwise offer it.
  const [draftNote, setDraftNote] = useState<null | { kind: "reloaded" | "unfinished"; draft: LogDraft }>(null);
  const logIds = logs.map((l) => l.id).join(",");
  useEffect(() => {
    if (readOnly) return;
    const d = readDraft(projectId);
    if (!d) return;
    // The log being fixed was deleted meanwhile: keep the work as a new log.
    const fixed = d.editingId && !logIds.split(",").includes(d.editingId) ? { ...d, editingId: null } : d;
    if (fixed.reloaded) {
      writeDraft(projectId, { ...fixed, reloaded: false });
      setDraftNote({ kind: "reloaded", draft: fixed });
      openDraft(fixed);
    } else {
      if (fixed !== d) writeDraft(projectId, fixed);
      setDraftNote({ kind: "unfinished", draft: fixed });
    }
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, readOnly]);
  function openDraft(d: LogDraft) {
    if (d.editingId) setEditingId(d.editingId);
    else setShowForm(true);
  }
  function discardDraft() {
    const d = readDraft(projectId);
    d?.photos.filter((p) => p.isNew).forEach((p) => void discardLogPhoto(projectId, p.key));
    clearDraft(projectId);
    setDraftNote(null);
  }
  const formOpen = showForm || !!editingId;

  const taskCounts = new Map<string, number>();
  for (const l of logs) taskCounts.set(l.taskNumber || NO_TASK, (taskCounts.get(l.taskNumber || NO_TASK) || 0) + 1);
  const visible = pickMode ? (task ? logs.filter((l) => l.taskNumber === task) : []) : multiTask && task ? logs.filter((l) => (task === NO_TASK ? !l.taskNumber : l.taskNumber === task)) : logs;
  const sorted = visible.slice().sort((a, b) => b.date.localeCompare(a.date));
  const needsPick = pickMode && !task;
  const formProps = {
    projectId,
    lineItems,
    leakNumbers,
    taskNumbers,
    lockedTask: pickMode && task ? task : undefined,
    defaultTask: !pickMode && task && task !== NO_TASK ? task : undefined,
    people,
    usualCrews,
    production,
    billedThrough,
    hasQuote,
  };

  const pdfUrl = (qs: string) => `/projects/${projectId}/logs-pdf?${qs}`;
  const allSelected = sorted.length > 0 && selected.length === sorted.length;
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <CollapsibleCard
      storageKey={`logs-${projectId}`}
      title="Daily Logs"
      summary={needsPick ? "pick your task request" : sorted.length ? `${sorted.length} log${sorted.length === 1 ? "" : "s"} · latest ${sorted[0].date}` : "none yet"}
      actions={
        !readOnly &&
        !needsPick && (
          <button onClick={() => setShowForm((s) => !s)} style={addBtnStyle}>
            + Add Entry
          </button>
        )
      }
    >

      {pickMode && taskLoaded && needsPick && (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 14, marginBottom: 12, background: "var(--surface-2)" }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Which task request are you working under today?</div>
          <p style={{ color: "var(--muted)", fontSize: "0.8rem", marginBottom: 10 }}>Pick it and the daily logs for that task request will show up.</p>
          {/* A new task request goes first, so a long list never has to be scrolled to add one. */}
          {!readOnly && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const t = typedTask.trim();
                if (t) chooseTask(t);
              }}
              style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14, alignItems: "center" }}
            >
              <span style={{ fontSize: "0.78rem", fontWeight: 700, textTransform: "uppercase", color: "var(--muted)" }}>New task request</span>
              <input value={typedTask} onChange={(e) => setTypedTask(e.target.value)} placeholder="Type it here, e.g. 070.58526" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
              <button type="submit" disabled={!typedTask.trim()} style={{ ...addBtnStyle, opacity: typedTask.trim() ? 1 : 0.5 }}>
                Use this one
              </button>
            </form>
          )}
          {!!taskNumbers.length && <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", color: "var(--muted)", marginBottom: 8 }}>Or pick one (newest first)</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {taskNumbers.map((t) => (
              <button key={t} onClick={() => chooseTask(t)} style={{ ...addBtnStyle, padding: "14px 18px", fontSize: "1rem", minHeight: 48 }}>
                {t}
                <span style={{ display: "block", fontSize: "0.7rem", fontWeight: 500, color: "var(--muted)" }}>
                  {taskCounts.get(t) || 0} log{(taskCounts.get(t) || 0) === 1 ? "" : "s"}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {pickMode && !needsPick && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 12, fontSize: "0.88rem" }}>
          <span style={{ color: "var(--muted)" }}>Task request:</span>
          <strong>{task}</strong>
          <button onClick={() => chooseTask("")} style={addBtnStyle}>
            Change
          </button>
        </div>
      )}
      {multiTask && isAdmin && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 12, fontSize: "0.82rem" }}>
          <span style={{ color: "var(--muted)" }}>Show task request:</span>
          <select value={task} onChange={(e) => chooseTask(e.target.value)} style={{ ...inputStyle, width: "auto", padding: "6px 10px" }}>
            <option value="">All task requests ({logs.length})</option>
            {[...taskNumbers, ...closedTaskNumbers].map((t) => (
              <option key={t} value={t}>
                {t}
                {closedTaskNumbers.includes(t) ? " (closed)" : ""} ({taskCounts.get(t) || 0})
              </option>
            ))}
            {!!taskCounts.get(NO_TASK) && <option value={NO_TASK}>No task number ({taskCounts.get(NO_TASK)})</option>}
          </select>
        </div>
      )}

      {draftNote && !readOnly && !needsPick && (draftNote.kind === "reloaded" ? formOpen : !formOpen) && (
        <div style={{ border: "1px solid var(--active)", background: "var(--active-bg)", borderRadius: 8, padding: "10px 12px", marginBottom: 12, fontSize: "0.85rem" }}>
          {draftNote.kind === "reloaded" ? (
            <>White Board was updated, so this page reloaded. Your log is still here. Check it and press {draftNote.draft.editingId ? "Save Changes" : "Add"}.</>
          ) : (
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: 1, minWidth: 200 }}>
                You have a daily log on this phone that wasn&apos;t saved
                {draftNote.draft.date ? ` (${draftNote.draft.date}${draftNote.draft.foreman ? `, ${draftNote.draft.foreman}` : ""})` : ""}.
              </span>
              <button
                type="button"
                onClick={() => {
                  openDraft(draftNote.draft);
                  setDraftNote(null);
                }}
                style={primaryBtnStyle}
              >
                Finish it
              </button>
              <button type="button" onClick={discardDraft} style={secondaryBtnStyle}>
                Discard
              </button>
            </div>
          )}
        </div>
      )}

      {showForm && !readOnly && !needsPick && (
        <LogForm
          {...formProps}
          onDone={() => {
            setShowForm(false);
            setDraftNote(null);
          }}
        />
      )}

      {isAdmin && sorted.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 10, fontSize: "0.8rem" }}>
          <strong style={{ textTransform: "uppercase", fontSize: "0.72rem", color: "var(--muted)" }}>Export to PDF</strong>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? [] : sorted.map((l) => l.id))} />
            Select all
          </label>
          <button disabled={!selected.length} onClick={() => window.open(pdfUrl(`ids=${selected.join(",")}`), "_blank")} style={{ ...addBtnStyle, opacity: selected.length ? 1 : 0.5 }}>
            Export selected ({selected.length})
          </button>
          <span style={{ color: "var(--muted)" }}>or a range:</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ ...inputStyle, width: "auto", padding: "5px 8px" }} />
          <span>to</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ ...inputStyle, width: "auto", padding: "5px 8px" }} />
          <button
            disabled={!from && !to}
            onClick={() => window.open(pdfUrl(`${from ? `from=${from}&` : ""}${to ? `to=${to}` : ""}`), "_blank")}
            style={{ ...addBtnStyle, opacity: from || to ? 1 : 0.5 }}
          >
            Export range
          </button>
        </div>
      )}

      {sorted.length ? (
        sorted.map((l) => {
          if (editingId === l.id && !readOnly) {
            return <LogForm
                key={l.id}
                {...formProps}
                initial={l}
                onDone={() => {
                  setEditingId(null);
                  setDraftNote(null);
                }}
              />;
          }
          const li = l.lineItem ? lineItems.find((x) => x.itemNo === l.lineItem) : null;
          return (
            <div key={l.id} style={rowStyle}>
              {isAdmin && <input type="checkbox" checked={selected.includes(l.id)} onChange={() => toggle(l.id)} style={{ marginTop: 4 }} aria-label="Select for PDF export" />}
              <div style={{ flex: 1 }}>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "0.72rem", color: "var(--muted)" }}>
                  {l.date}
                  {l.scopeChange && (
                    <span style={{ marginLeft: 8, background: "var(--danger)", color: "#fff", fontSize: "0.64rem", fontWeight: 700, padding: "2px 7px", borderRadius: 20, textTransform: "uppercase", fontFamily: "inherit" }}>
                      Different from quote
                    </span>
                  )}
                </div>
                <div style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--ink-soft)" }}>
                  Leak #: {l.leakNumber}
                  {l.foreman ? ` · Foreman: ${l.foreman}` : ""}
                  {l.taskNumber ? ` · Task #: ${l.taskNumber}` : ""}
                  {l.locusviewNumber ? ` · Locusview #: ${l.locusviewNumber}` : ""}
                  {l.lineItem ? ` · Item ${l.lineItem}${li?.description ? ` (${li.description})` : ""}` : ""}
                </div>
                {l.address && <div style={{ fontSize: "0.76rem", color: "var(--muted)", marginTop: 2 }}>{l.address}</div>}
                {!!l.quantities?.length && (
                  <div style={{ marginTop: 6 }}>
                    <div style={{ fontSize: "0.68rem", fontWeight: 700, textTransform: "uppercase", color: "var(--muted)", marginBottom: 3 }}>Installed</div>
                    {l.quantities.map((q) => {
                      const item = lineItems.find((x) => x.itemNo === q.itemNo);
                      return (
                        <div key={q.itemNo} style={{ fontSize: "0.82rem" }}>
                          <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                            {fmtQty(q.qty)}
                            {item?.unit ? ` ${item.unit}` : ""}
                          </span>{" "}
                          <span style={{ color: "var(--ink-soft)" }}>
                            · Item {q.itemNo}
                            {item?.description ? ` — ${item.description}` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
                {!!l.crew?.length && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                    {l.crew.map((c, i) => (
                      <span key={i} style={chipStyle}>
                        {c.name} · {c.position} · {c.hours}h
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: "0.85rem", marginTop: 6 }}>{l.description}</div>
                {!!l.photos?.length && <LogPhotos projectId={projectId} logId={l.id} count={l.photos.length} />}
                {l.editedAt && (
                  <div style={{ fontSize: "0.72rem", color: "var(--muted)", marginTop: 4 }}>
                    Edited{l.editedBy ? ` by ${l.editedBy}` : ""} on {new Date(l.editedAt).toLocaleDateString("en-US", { timeZone: "America/Chicago" })}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                {isAdmin && (
                  <button onClick={() => window.open(pdfUrl(`ids=${l.id}`), "_blank")} style={{ ...deleteBtnStyle, width: "auto", padding: "0 8px", fontSize: "0.72rem", fontWeight: 600 }} title="Export this log to PDF">
                    PDF
                  </button>
                )}
                {!readOnly && (
                  <>
                    <button onClick={() => setEditingId(l.id)} style={deleteBtnStyle} title="Edit this log">
                      ✎
                    </button>
                    <button
                      onClick={() => {
                        if (confirm("Delete this log entry?")) startTransition(() => deleteLog(projectId, l.id));
                      }}
                      style={deleteBtnStyle}
                      title="Delete"
                    >
                      🗑
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })
      ) : needsPick ? null : (
        <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>{multiTask && task ? "No daily logs for this task request yet." : "No daily logs yet."}</p>
      )}
    </CollapsibleCard>
  );
}

// A log's pictures: tap "N photos" to load them (links are made on demand), tap one to open it full size.
function LogPhotos({ projectId, logId, count }: { projectId: string; logId: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<{ url: string; caption: string; key: string }[] | null>(null);
  const [error, setError] = useState("");

  async function toggle() {
    if (open) return setOpen(false);
    setOpen(true);
    if (photos) return;
    const res = await getLogPhotoUrls(projectId, logId);
    if (res.error || !res.photos) setError(res.error || "Couldn't load the photos.");
    else setPhotos(res.photos);
  }

  return (
    <div style={{ marginTop: 8 }}>
      <button type="button" onClick={toggle} style={addBtnStyle}>
        📷 {count} photo{count === 1 ? "" : "s"} {open ? "▲" : "▼"}
      </button>
      {open && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 8, marginTop: 8 }}>
          {error && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{error}</span>}
          {!photos && !error && <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>Loading…</span>}
          {photos?.map((p, i) => (
            <a key={p.key} href={p.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none", color: "inherit" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={p.caption || `Photo ${i + 1}`} style={{ width: "100%", height: 100, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)" }} />
              {p.caption && <div style={{ fontSize: "0.72rem", color: "var(--ink-soft)", marginTop: 2 }}>{p.caption}</div>}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={labelStyle}>{label}</label>
      {children}
    </div>
  );
}

const cardStyle: React.CSSProperties = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 20 };
const headStyle: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, gap: 10 };
const addBtnStyle: React.CSSProperties = { background: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--ink)", padding: "6px 13px", borderRadius: 6, fontSize: "0.8rem", fontWeight: 600, cursor: "pointer" };
const rowStyle: React.CSSProperties = { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, padding: "12px 0", borderBottom: "1px solid var(--border)" };
const deleteBtnStyle: React.CSSProperties = { background: "none", border: "1px solid var(--border)", borderRadius: 5, width: 26, height: 26, cursor: "pointer", color: "var(--muted)", flexShrink: 0 };
const inputStyle: React.CSSProperties = { background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 6, padding: "8px 10px", fontSize: "0.85rem", color: "var(--ink)", fontFamily: "inherit", width: "100%" };
const labelStyle: React.CSSProperties = { display: "block", fontSize: "0.72rem", fontWeight: 600, color: "var(--muted)", textTransform: "uppercase", marginBottom: 5 };
const chipStyle: React.CSSProperties = { background: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--ink-soft)", fontSize: "0.76rem", padding: "3px 9px", borderRadius: 20 };
const primaryBtnStyle: React.CSSProperties = { background: "var(--rust)", color: "var(--rust-ink)", border: "none", borderRadius: 6, padding: "9px 16px", fontWeight: 600, cursor: "pointer", fontSize: "0.88rem" };
const secondaryBtnStyle: React.CSSProperties = { background: "var(--surface-2)", color: "var(--ink)", border: "none", borderRadius: 6, padding: "9px 16px", fontWeight: 600, cursor: "pointer", fontSize: "0.88rem" };
