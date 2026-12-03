// The pipeline safety copy of an O&M report: the original three-sheet paper form, box for box, with every field
// printed whether or not it was filled in. Sheet 1: job, leak and pipe. Sheet 2: pressure test, plastic, narrative,
// meter and sign-off. Sheet 3: pictures.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { clean, PAGE_H, PAGE_W } from "@/lib/pdf-writer";
import { OM_LOGO_PNG_BASE64 } from "@/lib/om-logo";
import { formatOmDate, type OmData } from "@/lib/om-report";
import type { OmPdfPhoto, OmPdfProject, OmPdfReport } from "@/lib/om-report-pdf";

const M = 36;
const W = PAGE_W - M * 2;
const INK = rgb(0.08, 0.08, 0.08);
const LINE = rgb(0.2, 0.2, 0.2);
const GREY = rgb(0.86, 0.86, 0.9);
const BLUE = rgb(0.56, 0.76, 0.95);
const SIZE = 8.5;
const LEAD = 10.5;
const PAD = 4;

// One box of the form: a bold label with its answer after it (or under it when it doesn't fit beside).
type Box = { label?: string; value?: string; fill?: ReturnType<typeof rgb>; center?: boolean; lines?: { label?: string; value?: string }[] };

class Form {
  page!: PDFPage;
  y = 0;
  constructor(public doc: PDFDocument, public font: PDFFont, public bold: PDFFont) {}
  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - M;
  }
  wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
    const out: string[] = [];
    for (const para of clean(text).split("\n")) {
      let line = "";
      for (let word of para.split(" ")) {
        // A single run too long for the box (a serial or batch number) is cut into pieces.
        while (font.widthOfTextAtSize(word, size) > maxW) {
          let n = word.length - 1;
          while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > maxW) n--;
          if (line) out.push(line);
          out.push(word.slice(0, n));
          line = "";
          word = word.slice(n);
        }
        const test = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(test, size) > maxW && line) {
          out.push(line);
          line = word;
        } else line = test;
      }
      out.push(line);
    }
    return out;
  }
  // Lays one box's text out into drawable runs, line by line.
  layout(b: Box, w: number): { text: string; bold: boolean; dx: number }[][] {
    const inner = w - PAD * 2;
    const rows: { text: string; bold: boolean; dx: number }[][] = [];
    for (const part of b.lines ?? [{ label: b.label, value: b.value }]) {
      const label = clean(part.label ?? "");
      const value = part.value ?? "";
      const labelW = label ? this.bold.widthOfTextAtSize(label + " ", SIZE) : 0;
      if (label && value && !value.includes("\n") && labelW + this.font.widthOfTextAtSize(clean(value), SIZE) <= inner) {
        rows.push([
          { text: label, bold: true, dx: 0 },
          { text: clean(value), bold: false, dx: labelW },
        ]);
        continue;
      }
      if (label) this.wrap(label, this.bold, SIZE, inner).forEach((t) => rows.push([{ text: t, bold: true, dx: 0 }]));
      if (value) this.wrap(value, this.font, SIZE, inner).forEach((t) => rows.push([{ text: t, bold: false, dx: 0 }]));
      if (!label && !value) rows.push([]);
    }
    return rows;
  }
  // A row of boxes; `widths` are fractions of the page width.
  row(widths: number[], boxes: Box[], minH = 16) {
    const ws = widths.map((f) => f * W);
    const texts = boxes.map((b, i) => this.layout(b, ws[i]));
    const h = Math.max(minH, ...texts.map((t) => t.length * LEAD + PAD * 2 - 2));
    if (this.y - h < M + 14) this.newPage();
    let x = M;
    boxes.forEach((b, i) => {
      this.page.drawRectangle({ x, y: this.y - h, width: ws[i], height: h, color: b.fill, borderColor: LINE, borderWidth: 0.7 });
      texts[i].forEach((runs, j) => {
        const lineW = runs.reduce((n, r) => Math.max(n, r.dx + (r.bold ? this.bold : this.font).widthOfTextAtSize(r.text, SIZE)), 0);
        const left = b.center ? x + (ws[i] - lineW) / 2 : x + PAD;
        for (const r of runs) this.page.drawText(r.text, { x: left + r.dx, y: this.y - PAD - SIZE - j * LEAD + 1, size: SIZE, font: r.bold ? this.bold : this.font, color: INK });
      });
      x += ws[i];
    });
    this.y -= h;
  }
  bar(title: string, fill = BLUE) {
    this.row([1], [{ label: title, fill, center: true }], 15);
  }
  gap(h = 7) {
    this.y -= h;
  }
  async image(bytes: Uint8Array): Promise<PDFImage | null> {
    try {
      return bytes[0] === 0x89 && bytes[1] === 0x50 ? await this.doc.embedPng(bytes) : await this.doc.embedJpg(bytes);
    } catch {
      return null;
    }
  }
}

const THIRDS = [1 / 3, 1 / 3, 1 / 3];

export async function buildOmSafetyForm(project: OmPdfProject, report: OmPdfReport, photos: OmPdfPhoto[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const f = new Form(doc, font, bold);
  const d: OmData = report.data;

  const t = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "");
  const date = (key: string) => (t(key) ? formatOmDate(t(key)) : "");
  const list = (key: string) => (Array.isArray(d[key]) ? (d[key] as string[]).join("\n") : "");
  const leakFound = t("leakFound") === "Leak found" ? "Yes" : t("leakFound") === "No leak found" ? "No" : "";
  const cause = t("cause") === "Other" && t("causeOther") ? `Other: ${t("causeOther")}` : t("cause");

  // ---- sheet 1 ----
  f.newPage();
  const logo = await doc.embedPng(Buffer.from(OM_LOGO_PNG_BASE64, "base64"));
  const lw = 120;
  const lh = (lw * logo.height) / logo.width;
  f.page.drawImage(logo, { x: (PAGE_W - lw) / 2, y: f.y - lh, width: lw, height: lh });
  f.y -= lh + 4;
  f.page.drawText("Report", { x: (PAGE_W - bold.widthOfTextAtSize("Report", 14)) / 2, y: f.y - 13, size: 14, font: bold, color: INK });
  f.y -= 20;

  const head = [0.16, 0.34, 0.16, 0.34];
  f.row(head, [{ label: "Date Performed:", fill: GREY }, { value: formatOmDate(report.date) }, { label: "Area:", fill: GREY }, { value: t("area") }], 20);
  f.row(head, [{ label: "Billing Info Office Only:", fill: GREY }, { value: t("officeJobInfo") }, { label: "Address:", fill: GREY }, { value: t("address") }], 24);
  f.gap();

  f.bar("Leak Information", GREY);
  f.row(THIRDS, [{ label: "Leak Found:", value: leakFound }, { label: "Grade of Leak:", value: t("grade") }, { label: "Cause of Leak:", value: cause }], 22);
  f.row([1], [{ label: "Issues related to EXCAVATION leak, if applicable", center: true }], 15);
  f.row(THIRDS, [{ label: "Notification Issues", fill: BLUE, center: true }, { label: "Locating Issues", fill: BLUE, center: true }, { label: "Excavation Issues", fill: BLUE, center: true }], 15);
  f.row(THIRDS, [{ value: list("notification") }, { value: list("locating") }, { value: list("excavationIssues") }], 28);
  f.bar("Root Causes");
  f.row([1], [{ value: list("rootCause") }], 16);
  f.gap();

  f.row([1], [{ label: "Main or Service:", value: t("pipeKind") }], 17);
  f.gap();

  const pipeSheet = (p: string, service: boolean) => {
    const type = t(`${p}pipeType`) === "Other" && t(`${p}pipeTypeOther`) ? `Other: ${t(`${p}pipeTypeOther`)}` : t(`${p}pipeType`);
    const s = service ? " (Service)" : "";
    f.row(THIRDS, [
      { label: service ? "Was the Service Pipe Exposed?" : "Was the Pipe Exposed?", value: t(`${p}exposed`) },
      { label: `Existing Type of Pipe${s}:`, value: type },
      { label: `Existing Pipe Size${s}:`, value: t(`${p}pipeSize`) },
    ], 28);
    f.row(THIRDS, [
      { label: service ? "Condition of Service:" : "Condition of Main:", value: t(`${p}conditionPipe`) },
      { lines: [{ label: `Condition of Coating${s}:`, value: t(`${p}conditionCoating`) }, { label: "Evidence of Internal Corrosion:", value: t(`${p}internalCorrosion`) }] },
      { label: `Coupons Sent In?${s}`, value: t(`${p}coupons`) },
    ], 28);
  };
  const soilRows = (p: string, service: boolean) => {
    f.row(THIRDS, [
      { label: "Pipe to Soil:", value: t(`${p}pipeToSoil`) },
      { label: "Volts:", value: t(`${p}volts`) },
      {
        lines: [
          { label: "Removed" },
          { label: "Ft:", value: t(`${p}removedFt`) },
          { label: "Type:", value: t(`${p}removedType`) },
          { label: "Installed" },
          { label: "Ft:", value: t(`${p}installedFt`) },
          { label: "Type:", value: t(`${p}installedType`) },
        ],
      },
    ], 40);
    f.row([2 / 3, 1 / 3], [{ label: "Batch Number:", value: t(`${p}batch`) }, { label: service ? "EFV# (Service):" : "EFV:", value: t(`${p}efv`) }], 18);
  };

  f.bar("Pipe Information (MAIN)", GREY);
  pipeSheet("", false);
  soilRows("", false);
  f.gap();
  f.bar("Pipe Information (Service)", GREY);
  pipeSheet("svc_", true);

  // ---- sheet 2 ----
  f.newPage();
  soilRows("svc_", true);
  f.gap(10);

  f.bar("Pressure Test");
  f.row(THIRDS, [{ label: "PSI:", value: t("psi") }, { label: "Minutes:", value: t("minutes") }, { label: "Date:", value: date("testDate") }], 18);
  f.row(THIRDS, [{ label: "Test Medium:", value: t("testMedium") }, { label: "Gauge Cert Date:", value: date("gaugeCertDate") }, { label: "Chart:", value: t("chart") }], 18);
  f.gap(10);

  f.row([1], [{ label: "Were Plastic Components Used?", value: t("plasticUsed") }], 18);
  f.gap(10);
  f.bar("Plastic Components");
  f.row([0.5, 0.5], [{ label: "Component", center: true }, { label: "Serial Number", center: true }], 15);
  const parts = Array.isArray(d.components) ? (d.components as Record<string, string>[]) : [];
  for (let i = 0; i < Math.max(parts.length, 4); i++) f.row([0.5, 0.5], [{ value: parts[i]?.component || "" }, { value: parts[i]?.serial || "" }], 16);
  f.gap(10);

  f.bar("Describe what happened and how repairs were made.");
  f.row([1], [{ value: t("narrative") }], 80);
  f.gap(10);

  f.bar("Meter Information");
  f.row(THIRDS, [{ label: "New Meter Number:", value: t("newMeterNumber") }, { label: "New Meter Reading:", value: t("newMeterReading") }, { label: "New Meter Type:", value: t("newMeterType") }], 22);
  f.row(THIRDS, [{ label: "Old Meter Number:", value: t("oldMeterNumber") }, { label: "Old Meter Reading:", value: t("oldMeterReading") }, { label: "Old Meter Type:", value: t("oldMeterType") }], 22);
  f.row(THIRDS, [{ label: "Completed By:", value: t("completedBy") }, { label: "Outside Contractor:", value: t("outsideContractor") }, { label: "Name of Contractor:", value: t("contractorName") }], 22);
  const signature = report.signature?.startsWith("data:image/png;base64,") ? await f.image(Buffer.from(report.signature.split(",")[1], "base64")) : null;
  const sigH = 54;
  if (f.y - sigH < M + 14) f.newPage();
  const sigTop = f.y;
  f.row(THIRDS, [{ label: "Name of Tech:", value: report.technician || "" }, { label: "Signature:" }, {}], sigH);
  if (signature) {
    const scale = Math.min((W / 3 - PAD * 2) / signature.width, (sigH - 16) / signature.height);
    f.page.drawImage(signature, { x: M + W / 3 + PAD, y: sigTop - sigH + 3, width: signature.width * scale, height: signature.height * scale });
  }

  // ---- sheet 3 (and more only if there are more than six pictures) ----
  const boxW = (W - 12) / 2;
  const boxH = 200;
  const perPage = 6;
  const count = Math.max(photos.length, 5);
  for (let i = 0; i < count; i++) {
    if (i % perPage === 0) {
      f.newPage();
      f.page.drawText("Pictures", { x: M, y: f.y - 13, size: 13, font: bold, color: INK });
      f.y -= 24;
    }
    const col = i % 2;
    const x = M + col * (boxW + 12);
    const p = photos[i];
    f.page.drawText(clean(`Pic ${i + 1}:${p?.caption ? ` ${p.caption}` : ""}`).slice(0, 62), { x, y: f.y - 10, size: SIZE, font, color: INK });
    const img = p ? await f.image(p.bytes) : null;
    if (img) {
      const scale = Math.min(boxW / img.width, boxH / img.height);
      f.page.drawImage(img, { x, y: f.y - 16 - img.height * scale, width: img.width * scale, height: img.height * scale });
    }
    if (col === 1 || i === count - 1) f.y -= boxH + 26;
  }

  const label = clean(`${project.companyName} - ${project.projectNumber ? `${project.projectNumber} - ` : ""}${project.name}`);
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawText(`Page ${i + 1} of ${pages.length}`, { x: PAGE_W - M - 56, y: 20, size: 7.5, font, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(label, { x: M, y: 20, size: 7.5, font, color: rgb(0.45, 0.45, 0.45) });
  });
  return doc.save();
}
