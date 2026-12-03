// O&M field report: the standard O&M sheet, filled in top to bottom on every work order (plus a short "new job site
// info" form for scoping visits). These definitions drive the on-screen form, what gets saved (cleanOmData drops
// anything not on the form) and the short PDF; the pipeline safety copy (lib/om-form-pdf.ts) lays out the same keys.

export type OmFieldType = "text" | "number" | "date" | "time" | "textarea" | "choice" | "checks" | "yesno" | "rows";

export type OmField = {
  key: string;
  label: string;
  type: OmFieldType;
  options?: string[]; // choice, checks
  columns?: { key: string; label: string }[]; // rows
  wide?: boolean; // takes the full width (otherwise two fields share a line)
  showIf?: { key: string; equals: string }; // only asked when another answer is this
  officeOnly?: boolean; // only admins fill it in
  placeholder?: string;
  na?: boolean; // required items that don't apply to every job can be answered "N/A" with one tap
  surveyOnly?: boolean; // asked on a site-info visit only: the work order sheet has no such box
};

export type OmSection = { id: string; title: string; hint?: string; fields: OmField[] };

export type OmValue = string | string[] | Record<string, string>[];
export type OmData = Record<string, OmValue>;

export type OmPhoto = { key: string; caption: string };

export const MAX_OM_PHOTOS = 10;

// Always asked, whatever the job. The date is its own column.
export const OM_HEADER_FIELDS: OmField[] = [
  { key: "area", label: "Area", type: "text", placeholder: "e.g. Livingston", na: true },
  { key: "customerName", label: "Customer name", type: "text", surveyOnly: true },
  { key: "phone", label: "Phone number", type: "text", surveyOnly: true },
  { key: "address", label: "Address", type: "text", wide: true },
  { key: "officeJobInfo", label: "Billing info (office only)", type: "text", wide: true, officeOnly: true },
];

const YESNO = ["Yes", "No"];
const CONDITION = ["Good", "Fair", "Poor"];

// The paper form has the same boxes twice, once for the main and once for the service. Service answers are kept under
// "svc_" keys. Pipe to soil, volts and batch number are the boxes pipeline safety requires.
function pipeFields(prefix: string, which: "main" | "service"): OmField[] {
  const k = (key: string) => prefix + key;
  return [
    { key: k("exposed"), label: which === "main" ? "Was the pipe exposed?" : "Was the service pipe exposed?", type: "yesno" },
    { key: k("pipeType"), label: "Existing type of pipe", type: "choice", wide: true, options: ["Cast iron", "Steel", "PE", "PVC", "Other"] },
    { key: k("pipeTypeOther"), label: "Other type", type: "text", showIf: { key: k("pipeType"), equals: "Other" } },
    { key: k("pipeSize"), label: "Existing pipe size", type: "text" },
    { key: k("conditionPipe"), label: which === "main" ? "Condition of main" : "Condition of service", type: "choice", options: CONDITION },
    { key: k("conditionCoating"), label: "Condition of coating", type: "choice", options: CONDITION },
    { key: k("internalCorrosion"), label: "Evidence of internal corrosion?", type: "yesno" },
    { key: k("coupons"), label: "Coupons sent in?", type: "yesno" },
    { key: k("pipeToSoil"), label: "Pipe to soil", type: "text", na: true },
    { key: k("volts"), label: "Volts", type: "text", na: true },
    { key: k("removedFt"), label: "Removed (ft)", type: "text" },
    { key: k("removedType"), label: "Removed type", type: "text" },
    { key: k("installedFt"), label: "Installed (ft)", type: "text" },
    { key: k("installedType"), label: "Installed type", type: "text" },
    { key: k("batch"), label: "Batch number", type: "text", na: true },
    ...(which === "main" ? [{ key: "dr11", label: "DR 11", type: "text" } as OmField] : []),
    { key: k("efv"), label: which === "main" ? "EFV" : "EFV # (service)", type: "text" },
  ];
}

export const OM_SECTIONS: Record<string, OmSection> = {
  leak: {
    id: "leak",
    title: "Leak information",
    fields: [
      { key: "leakFound", label: "Leak found?", type: "choice", options: ["Leak found", "No leak found"] },
      { key: "grade", label: "Grade of leak", type: "choice", options: ["1", "2", "3"], showIf: { key: "leakFound", equals: "Leak found" } },
      {
        key: "cause",
        label: "Cause of leak",
        type: "choice",
        wide: true,
        options: ["Corrosion", "Excavation", "Incorrect operations", "Natural force", "Pipe weld and joint failure", "Equipment failure", "Outside force", "Other"],
        showIf: { key: "leakFound", equals: "Leak found" },
      },
      { key: "causeOther", label: "Other cause", type: "text", wide: true, showIf: { key: "cause", equals: "Other" } },
    ],
  },
  excavation: {
    id: "excavation",
    title: "Excavation leak: check all that apply",
    hint: "Shown because the cause of the leak is Excavation.",
    fields: [
      {
        key: "notification",
        label: "Notification issues",
        type: "checks",
        wide: true,
        options: [
          "No notification made to the One-Call Center 811",
          "Excavator dug outside area described on ticket",
          "Excavator dug prior to valid start date/time",
          "Excavator dug after valid ticket expired",
          "Excavator provided incorrect notification information",
        ],
      },
      {
        key: "locating",
        label: "Locating issues",
        type: "checks",
        wide: true,
        options: [
          "Facility NOT marked due to abandoned facility",
          "Facility NOT marked due to incorrect facility records/maps",
          "Facility NOT marked due to locator error",
          "Facility NOT marked due to NO response from operator/contractor locator",
          "Facility NOT marked due to incomplete marks at damage location",
          "Facility NOT marked due to tracer wire issue",
          "Facility NOT marked due to UNLOCATABLE FACILITY",
          "Facility MARKED inaccurately due to abandoned facility",
          "Facility MARKED inaccurately due to incorrect facility records/maps",
          "Facility MARKED inaccurately due to LOCATOR error",
          "Facility MARKED inaccurately due to tracer wire",
        ],
      },
      {
        key: "excavationIssues",
        label: "Excavation issues",
        type: "checks",
        wide: true,
        options: [
          "Excavator dug prior to verifying marks by test-hole (POTHOLE)",
          "Excavator failed to maintain clearance after verifying marks",
          "Excavator failed to protect shore/support facilities",
          "Improper back filling practices",
          "Marks faded or not maintained",
          "Improper excavation practice not listed above",
        ],
      },
      {
        key: "rootCause",
        label: "Root cause",
        type: "checks",
        wide: true,
        options: ["Previous damage", "Deteriorated facility", "One Call Center error", "Root cause not listed"],
      },
    ],
  },
  riser: {
    id: "riser",
    title: "Riser check",
    fields: [
      { key: "riserHot", label: "Riser is hot (live gas)?", type: "yesno" },
      { key: "riserCustomerSide", label: "Customer side installed?", type: "yesno" },
    ],
  },
  kind: {
    id: "kind",
    title: "Main or service",
    fields: [{ key: "pipeKind", label: "Main or service", type: "choice", options: ["Main", "Service"] }],
  },
  pipe: { id: "pipe", title: "Pipe information (main)", fields: pipeFields("", "main") },
  pipeService: { id: "pipeService", title: "Pipe information (service)", fields: pipeFields("svc_", "service") },
  pressure: {
    id: "pressure",
    title: "Pressure test",
    fields: [
      { key: "psi", label: "Pressure test (PSI)", type: "number" },
      { key: "minutes", label: "Minutes", type: "number" },
      { key: "testDate", label: "Date", type: "date" },
      { key: "testMedium", label: "Test medium", type: "text" },
      { key: "gaugeCertDate", label: "Gauge cert date", type: "date" },
      { key: "chart", label: "Chart?", type: "yesno" },
    ],
  },
  plastic: {
    id: "plastic",
    title: "Plastic components",
    hint: "If plastic was used, list every plastic component with its serial number.",
    fields: [
      { key: "plasticUsed", label: "Were plastic components used?", type: "yesno", wide: true },
      {
        showIf: { key: "plasticUsed", equals: "Yes" },
        key: "components",
        label: "Components used",
        type: "rows",
        wide: true,
        columns: [
          { key: "component", label: "Component" },
          { key: "serial", label: "Serial number" },
        ],
      },
    ],
  },
  materials: {
    id: "materials",
    title: "Materials used",
    fields: [{ key: "materials", label: "What was used", type: "textarea", wide: true, placeholder: "Type in what was used, e.g. 20 ft of 2 in. PE, 3 couplings, 1 tee" }],
  },
  survey: {
    id: "survey",
    title: "New job information",
    hint: "What the office needs to price or schedule this job.",
    fields: [
      { key: "serviceInfo", label: "Service info", type: "text", wide: true, placeholder: "e.g. new 3/4 in. service for a house" },
      { key: "mainSize", label: "Main size", type: "text", placeholder: "e.g. 2 in. PE" },
      { key: "footage", label: "Footage", type: "text", placeholder: "e.g. 85 ft" },
      { key: "riserAvailable", label: "Riser available?", type: "yesno" },
      { key: "boreOrCut", label: "Bore or open cut", type: "choice", options: ["Bore", "Open cut"] },
    ],
  },
  meter: {
    id: "meter",
    title: "Meter information",
    fields: [
      { key: "newMeterNumber", label: "New meter number", type: "text" },
      { key: "newMeterReading", label: "New meter reading", type: "text" },
      { key: "newMeterType", label: "New meter type", type: "text" },
      { key: "oldMeterNumber", label: "Old meter number", type: "text" },
      { key: "oldMeterReading", label: "Old meter reading", type: "text" },
      { key: "oldMeterType", label: "Old meter type", type: "text" },
      { key: "meterDate", label: "Date", type: "date" },
      { key: "meterTime", label: "Time", type: "time" },
      { key: "outsideContractor", label: "Outside contractor?", type: "yesno" },
      { key: "contractorName", label: "Name of contractor", type: "text", showIf: { key: "outsideContractor", equals: "Yes" } },
    ],
  },
};

// Order the sections print in, whatever order they were added.
const SECTION_ORDER = ["survey", "leak", "excavation", "kind", "pipe", "pipeService", "pressure", "plastic", "meter", "riser", "materials"];

// The standard sheet, in its own order (excavation joins in when the leak's cause is Excavation). Riser check,
// materials used, DR 11 and the meter date and time are our own additions: not on the paper sheet, so they don't print
// on the pipeline safety copy.
const SHEET = ["leak", "kind", "pipe", "pipeService", "pressure", "plastic", "meter", "riser", "materials"];
// Sections a report can carry besides the sheet (none now).
export const OPTIONAL_SECTIONS: string[] = [];

// Signed off at the bottom of every report (name of tech and signature are stored on their own).
export const OM_SIGNOFF_FIELDS: OmField[] = [{ key: "completedBy", label: "Completed by", type: "text" }];

export const OM_NARRATIVE: OmField = { key: "narrative", label: "Describe what happened and how repairs were made", type: "textarea", wide: true };

// The closing free-text box. Repair-type jobs ask what was done and require it; a job survey just takes notes.
export type OmNarrative = { title: string; label: string; required: boolean; missing: string };
const DEFAULT_NARRATIVE: OmNarrative = { title: "Describe what happened", label: OM_NARRATIVE.label, required: true, missing: "Describe what happened and how the work was done." };

export type OmJobType = { id: string; label: string; blurb: string; sections: string[]; preset?: OmData; narrative?: Partial<OmNarrative> };

// "work" is the standard sheet and "survey" the site-info visit; those are the two a new report can be. The others are
// kinds of reports saved before the sheet became one form, kept so they still read and edit.
export const OM_JOB_TYPES: OmJobType[] = [
  { id: "work", label: "Work order", blurb: "The standard O&M sheet", sections: [] },
  { id: "leak", label: "Gas leak repair", blurb: "Leak details, pipe, pressure test, plastic components, materials", sections: ["pressure", "materials"] },
  { id: "service", label: "New service", blurb: "Service pipe, pressure test, plastic components, materials, meter", sections: ["pressure", "materials", "meter"], preset: { pipeKind: "Service" } },
  { id: "meter", label: "Meter change", blurb: "Old and new meter, materials", sections: ["meter", "materials"] },
  { id: "riser", label: "Riser check / pressure test", blurb: "Riser hot check, pressure test, materials", sections: ["riser", "pressure", "materials"] },
  { id: "other", label: "Other maintenance", blurb: "Materials; add any section you need", sections: ["materials"] },
  {
    id: "survey",
    label: "New job site info",
    blurb: "Going out to gather info: service, main size, footage, riser, bore or open cut",
    sections: ["survey"],
    narrative: { title: "Notes", label: "Notes (access, obstacles, anything else the office should know)", required: false },
  },
];

export const omJobType = (id: string) => OM_JOB_TYPES.find((j) => j.id === id);

export const omNarrative = (jobTypeId: string): OmNarrative => ({ ...DEFAULT_NARRATIVE, ...(omJobType(jobTypeId)?.narrative ?? {}) });

// A site survey is its own thing; every work order is the whole standard sheet.
function includedSections(jobTypeId: string, extras: string[], data: OmData): Set<string> {
  const jt = omJobType(jobTypeId);
  if (!jt) return new Set();
  const included = new Set([...jt.sections, ...extras]);
  if (jobTypeId === "survey") return included;
  for (const id of SHEET) included.add(id);
  if (data.cause === "Excavation" && data.leakFound === "Leak found") included.add("excavation");
  return included;
}

export function sectionsFor(jobTypeId: string, extras: string[], data: OmData): OmSection[] {
  const included = includedSections(jobTypeId, extras, data);
  return SECTION_ORDER.filter((id) => included.has(id)).map((id) => OM_SECTIONS[id]);
}

// The boxes pipeline safety requires on every work order (highlighted on their copy of the form). Keys here; the
// rules for when each applies are in missingRequired and isRequired.
export function isRequired(key: string, jobTypeId: string, data: OmData): boolean {
  if (key === "address") return true;
  if (jobTypeId === "survey") return false;
  if (["area", "leakFound", "plasticUsed", "completedBy", "narrative"].includes(key)) return true;
  if (data.leakFound === "Leak found" && ["grade", "cause"].includes(key)) return true;
  if (data.cause === "Other" && data.leakFound === "Leak found" && key === "causeOther") return true;
  if (data.plasticUsed === "Yes" && key === "components") return true;
  const prefix = data.pipeKind === "Service" ? "svc_" : "";
  return ["pipeToSoil", "volts", "batch"].some((k) => prefix + k === key);
}

// What still has to be answered, in the words on the form. Empty means the report can be submitted.
export function missingRequired(jobTypeId: string, data: OmData, signoff: { technician: string; signature: string | null }): string[] {
  const missing: string[] = [];
  const has = (key: string) => {
    const v = data[key];
    return Array.isArray(v) ? v.length > 0 : !!String(v ?? "").trim();
  };
  const need = (f: OmField, where = "") => {
    if (isRequired(f.key, jobTypeId, data) && !has(f.key)) missing.push(where ? `${f.label} (${where})` : f.label);
  };
  OM_HEADER_FIELDS.forEach((f) => need(f));
  if (jobTypeId !== "survey") {
    OM_SECTIONS.leak.fields.forEach((f) => need(f));
    if (data.cause === "Excavation" && data.leakFound === "Leak found") {
      if (!has("notification") && !has("excavationIssues") && !has("locating")) missing.push("At least one excavation, notification or locating issue");
      if (!has("rootCause")) missing.push("Root cause");
    }
    const service = data.pipeKind === "Service";
    OM_SECTIONS[service ? "pipeService" : "pipe"].fields.forEach((f) => need(f, service ? "service pipe" : "main pipe"));
    OM_SECTIONS.plastic.fields.forEach((f) => need(f));
  }
  if (omNarrative(jobTypeId).required && !has("narrative")) missing.push(omNarrative(jobTypeId).label);
  if (jobTypeId !== "survey") OM_SIGNOFF_FIELDS.forEach((f) => need(f));
  if (!signoff.technician.trim()) missing.push("Name of tech");
  if (jobTypeId !== "survey" && !signoff.signature) missing.push("Signature");
  return missing;
}

// Reports saved before the service pipe had its own sheet kept a service job's pipe answers in the main boxes.
export function upgradeOmData(data: OmData): OmData {
  if (data.pipeKind !== "Service" || Object.keys(data).some((k) => k.startsWith("svc_"))) return data;
  const out: OmData = { ...data };
  for (const f of pipeFields("", "main")) {
    if (f.key === "dr11" || out[f.key] === undefined) continue;
    out[`svc_${f.key}`] = out[f.key];
    delete out[f.key];
  }
  return out;
}

// Every module of the original O&M report template, in order. The office print (pipeline safety copy) includes all of them
// whether or not the technician filled them in; the job survey is its own kind of job, not part of that template.
export const printSectionsFor = (jobTypeId: string): OmSection[] =>
  jobTypeId === "survey" ? [OM_SECTIONS.survey] : SECTION_ORDER.filter((id) => id !== "survey").map((id) => OM_SECTIONS[id]);


// How one field reads on that full print: answers as text; choices and checklists with every option shown and the
// picked ones marked, so a blank module still looks like the paper form.
export function printOmValue(f: OmField, v: OmValue | undefined): string {
  if (f.type === "choice" || f.type === "yesno") {
    const options = f.type === "yesno" ? YESNO : f.options!;
    return options.map((o) => `${v === o ? "[X]" : "[ ]"} ${o}`).join("    ");
  }
  if (f.type === "checks") {
    const picked = Array.isArray(v) ? (v as string[]) : [];
    return f.options!.map((o) => `${picked.includes(o) ? "[X]" : "[ ]"} ${o}`).join("\n");
  }
  if (f.type === "rows") {
    const lines = formatOmValue(f, v).split("\n").filter(Boolean);
    while (lines.length < 4) lines.push(" ");
    return lines.join("\n");
  }
  return formatOmValue(f, v);
}

export function fieldVisible(f: OmField, data: OmData): boolean {
  return !f.showIf || data[f.showIf.key] === f.showIf.equals;
}

// Keeps only what's on this report's form, in the right shape, so a hidden section's leftover answers (or a
// hand-built request) never get saved.
export function cleanOmData(jobTypeId: string, extras: string[], raw: unknown, opts: { isAdmin: boolean }): OmData {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: OmData = {};

  const take = (fields: OmField[]) => {
    for (const f of fields) {
      if (f.officeOnly && !opts.isAdmin) continue;
      if (f.surveyOnly && jobTypeId !== "survey") continue;
      if (!fieldVisible(f, out)) continue;
      const v = src[f.key];
      if (f.type === "choice" || f.type === "yesno") {
        const allowed = f.type === "yesno" ? YESNO : f.options!;
        if (typeof v === "string" && allowed.includes(v)) out[f.key] = v;
      } else if (f.type === "checks") {
        if (Array.isArray(v)) {
          const picked = f.options!.filter((o) => v.includes(o));
          if (picked.length) out[f.key] = picked;
        }
      } else if (f.type === "rows") {
        if (Array.isArray(v)) {
          const rows = v
            .slice(0, 30)
            .map((r) => Object.fromEntries(f.columns!.map((c) => [c.key, String((r as Record<string, unknown>)?.[c.key] ?? "").trim().slice(0, 200)])))
            .filter((r) => Object.values(r).some(Boolean));
          if (rows.length) out[f.key] = rows;
        }
      } else if (typeof v === "string") {
        const t = v.trim().slice(0, f.type === "textarea" ? 6000 : 300);
        if (t) out[f.key] = t;
      }
    }
  };

  take(OM_HEADER_FIELDS);
  // Sections are resolved as answers come in: excavation depends on the leak answers, the pipe sheet on main/service.
  for (const id of SECTION_ORDER) {
    if (includedSections(jobTypeId, extras, out).has(id)) take(OM_SECTIONS[id].fields);
  }
  take([OM_NARRATIVE]);
  take(OM_SIGNOFF_FIELDS);
  return out;
}

// Plain-text version of an answer for the report view and the PDF; "" when nothing was answered.
export function formatOmValue(f: OmField, v: OmValue | undefined): string {
  if (v === undefined) return "";
  if (typeof v === "string") return f.type === "date" ? fmtDate(v) : f.type === "time" ? fmtTime(v) : v;
  if (f.type === "rows") return (v as Record<string, string>[]).map((r) => f.columns!.map((c) => r[c.key]).filter(Boolean).join(" - ")).join("\n");
  return (v as string[]).join("\n");
}

function fmtDate(iso: string) {
  const d = new Date(iso + "T00:00:00");
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "numeric" });
}

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return t;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

export const formatOmDate = fmtDate;
