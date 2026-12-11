import { readFileSync } from "node:fs";
import path from "node:path";

import metrics from "@/lib/pdf/fonts/metrics.json";

/**
 * Practiq-styled A4 report PDF (summaries, outstanding, statements, voucher fallbacks).
 * Embeds Cormorant (headings), Lato (body) and Spline Sans Mono (numbers). Multi-page safe.
 */

export type ReportColumn = { label: string; width: number; align?: "left" | "right" | "center"; mono?: boolean };
export type ReportKpi = { label: string; value: string; note?: string };
export type ReportDoc = {
  firm: string;
  gstin?: string;
  title: string;
  subtitle?: string;
  period?: string;
  kpis?: ReportKpi[];
  columns: ReportColumn[];
  rows: string[][];
  totals?: string[];
  note?: string;
  sections?: { title: string; columns: ReportColumn[]; rows: string[][]; totals?: string[] }[];
};

type FontKey = "display" | "body" | "bold" | "mono";
type Rgb = [number, number, number];
const hex = (value: string): Rgb => [parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255];
const C = {
  primary: hex("#247A4B"),
  primaryContainer: hex("#14532D"),
  text: hex("#191C19"),
  muted: hex("#404941"),
  outline: hex("#C0C9BE"),
  low: hex("#F2F4EE"),
  container: hex("#ECEFE9"),
  white: hex("#FFFFFF"),
};
const W = 595;
const H = 842;
const L = 36;
const R = W - 36;
const BOTTOM = 64;

const fontCache = new Map<string, Buffer>();
function fontBytes(file: string): Buffer {
  let bytes = fontCache.get(file);
  if (!bytes) {
    bytes = readFileSync(path.join(process.cwd(), "public", "fonts", file));
    fontCache.set(file, bytes);
  }
  return bytes;
}

function winAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.replace(/₹/g, "Rs. ")) {
    const code = ch.charCodeAt(0);
    out.push(code >= 32 && code <= 255 ? code : ch === "•" ? 0x95 : 0x3f);
  }
  return out;
}

function textWidth(text: string, size: number, font: FontKey): number {
  const widths = (metrics as Record<FontKey, { widths: number[] }>)[font].widths;
  return winAnsi(text).reduce((sum, code) => sum + (widths[code - 32] ?? 500), 0) * size / 1000;
}

function pdfString(text: string): string {
  return winAnsi(text).map((code) => {
    const ch = String.fromCharCode(code);
    return ch === "\\" || ch === "(" || ch === ")" ? "\\" + ch : ch;
  }).join("");
}

class Doc {
  pages: string[][] = [];
  ops: string[] = [];
  constructor() {
    this.pages.push(this.ops);
  }
  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
  }
  rect(x: number, y: number, w: number, h: number, fill?: Rgb, stroke?: Rgb) {
    if (fill) this.ops.push(fill.join(" ") + " rg");
    if (stroke) this.ops.push(stroke.join(" ") + " RG 0.6 w");
    this.ops.push([x, H - y - h, w, h].map((n) => n.toFixed(2)).join(" ") + " re " + (fill && stroke ? "B" : fill ? "f" : "S"));
  }
  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = C.outline) {
    this.ops.push(color.join(" ") + " RG 0.5 w " + x1.toFixed(2) + " " + (H - y1).toFixed(2) + " m " + x2.toFixed(2) + " " + (H - y2).toFixed(2) + " l S");
  }
  text(x: number, y: number, value: string, size: number, font: FontKey, color: Rgb = C.text, align: "left" | "right" | "center" = "left") {
    if (!value) return;
    const w = textWidth(value, size, font);
    const left = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
    const name = { display: "F1", body: "F2", bold: "F3", mono: "F4" }[font];
    this.ops.push("BT " + color.join(" ") + " rg /" + name + " " + size + " Tf " + left.toFixed(2) + " " + (H - y).toFixed(2) + " Td (" + pdfString(value) + ") Tj ET");
  }
}

function clip(text: string, maxWidth: number, size: number, font: FontKey): string {
  if (textWidth(text, size, font) <= maxWidth) return text;
  let value = text;
  while (value.length > 1 && textWidth(value + "...", size, font) > maxWidth) value = value.slice(0, -1);
  return value + "...";
}

export function reportPdf(doc: ReportDoc): Buffer {
  const d = new Doc();
  const drawHeader = (continued: boolean) => {
    d.rect(0, 0, W, 6, C.primary);
    d.rect(L, 22, 34, 34, C.primaryContainer);
    d.text(L + 17, 45, initials(doc.firm), 14, "display", C.white, "center");
    d.text(L + 44, 38, doc.firm || "Practiq", 18, "display", C.text);
    if (doc.gstin) d.text(L + 44, 52, "GSTIN: " + doc.gstin, 8, "mono", C.muted);
    d.text(R, 36, doc.title + (continued ? " (continued)" : ""), 20, "display", C.primaryContainer, "right");
    if (doc.period) d.text(R, 51, doc.period, 8.5, "mono", C.muted, "right");
    d.line(L, 66, R, 66);
    return 66;
  };

  let y = drawHeader(false) + 18;
  if (doc.subtitle) {
    d.text(L, y, doc.subtitle, 9.5, "body", C.muted);
    y += 14;
  }
  if (doc.kpis && doc.kpis.length) {
    const gap = 10;
    const count = doc.kpis.length;
    const kw = (R - L - gap * (count - 1)) / count;
    doc.kpis.forEach((kpi, index) => {
      const x = L + index * (kw + gap);
      d.rect(x, y, kw, 54, C.white, C.outline);
      d.rect(x, y, 3, 54, C.primary);
      d.text(x + 12, y + 16, kpi.label.toUpperCase(), 7, "bold", C.muted);
      d.text(x + 12, y + 36, clip(kpi.value, kw - 20, 15, "display"), 15, "display", index === count - 1 ? C.primary : C.text);
      if (kpi.note) d.text(x + 12, y + 48, clip(kpi.note, kw - 20, 7, "body"), 7, "body", C.muted);
    });
    y += 68;
  }

  const drawTable = (columns: ReportColumn[], rows: string[][], totals?: string[]) => {
    const totalWidth = columns.reduce((sum, col) => sum + col.width, 0);
    const scale = (R - L) / totalWidth;
    const cols = columns.map((col) => ({ ...col, width: col.width * scale }));
    const header = () => {
      d.rect(L, y, R - L, 20, C.container);
      let x = L;
      for (const col of cols) {
        const align = col.align ?? "left";
        d.text(align === "right" ? x + col.width - 6 : align === "center" ? x + col.width / 2 : x + 6, y + 13.5, col.label, 7.5, "bold", C.muted, align);
        x += col.width;
      }
      y += 20;
    };
    header();
    const rowH = 19;
    if (rows.length === 0) {
      d.text((L + R) / 2, y + 16, "No entries in this period.", 9, "body", C.muted, "center");
      y += 28;
    }
    rows.forEach((row, index) => {
      if (y + rowH > H - BOTTOM) {
        d.newPage();
        y = drawHeader(true) + 18;
        header();
      }
      if (index % 2 === 1) d.rect(L, y, R - L, rowH, C.low);
      let x = L;
      cols.forEach((col, ci) => {
        const value = row[ci] ?? "";
        const align = col.align ?? "left";
        const font: FontKey = col.mono || align === "right" ? "mono" : "body";
        d.text(align === "right" ? x + col.width - 6 : align === "center" ? x + col.width / 2 : x + 6, y + 13, clip(value, col.width - 6, 7.5, font), 7.5, font, C.text, align);
        x += col.width;
      });
      d.line(L, y + rowH, R, y + rowH);
      y += rowH;
    });
    if (totals) {
      if (y + rowH > H - BOTTOM) {
        d.newPage();
        y = drawHeader(true) + 18;
        header();
      }
      d.rect(L, y, R - L, rowH + 1, C.low);
      let x = L;
      cols.forEach((col, ci) => {
        const value = totals[ci] ?? "";
        const align = col.align ?? "left";
        d.text(align === "right" ? x + col.width - 6 : x + 6, y + 13.5, clip(value, col.width - 8, 8, "bold"), 8, "bold", C.text, align);
        x += col.width;
      });
      y += rowH + 1;
    }
    d.rect(L, 0, 0, 0); // no-op keeps layout simple
    y += 16;
  };

  drawTable(doc.columns, doc.rows, doc.totals);
  for (const section of doc.sections ?? []) {
    if (y + 70 > H - BOTTOM) {
      d.newPage();
      y = drawHeader(true) + 18;
    }
    d.text(L, y, section.title, 14, "display", C.primaryContainer);
    y += 10;
    drawTable(section.columns, section.rows, section.totals);
  }
  if (doc.note) {
    if (y + 20 > H - BOTTOM) {
      d.newPage();
      y = drawHeader(true) + 18;
    }
    d.text(L, y, doc.note, 8, "body", C.muted);
  }

  const total = d.pages.length;
  d.pages.forEach((ops, index) => {
    d.ops = ops;
    d.rect(0, H - 32, W, 32, C.container);
    d.line(0, H - 32, W, H - 32);
    d.rect(L, H - 23, 13, 13, C.primary);
    d.text(L + 19, H - 13, "Practiq", 11, "display", C.text);
    d.text(L + 58, H - 13, "-  WhatsApp-first Accounting & Tally Sync", 7.5, "body", C.muted);
    d.text(R, H - 13, "Page " + (index + 1) + " of " + total, 7.5, "mono", C.muted, "right");
  });
  return buildPdf(d.pages.map((ops) => ops.join("\n")));
}

function initials(name: string): string {
  const words = (name || "P").replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "P") + (words[1]?.[0] ?? "")).toUpperCase();
}

function buildPdf(streams: string[]): Buffer {
  const fonts: { key: FontKey; name: string }[] = [
    { key: "display", name: "F1" },
    { key: "body", name: "F2" },
    { key: "bold", name: "F3" },
    { key: "mono", name: "F4" },
  ];
  const objects: (string | Buffer)[] = [];
  const add = (value: string | Buffer) => {
    objects.push(value);
    return objects.length;
  };
  const catalog = add("");
  const pagesId = add("");
  const pageIds = streams.map(() => add(""));
  const contentIds = streams.map((stream) => add("<< /Length " + Buffer.byteLength(stream, "latin1") + " >>\nstream\n" + stream + "\nendstream"));
  const fontIds: number[] = [];
  for (const font of fonts) {
    const m = (metrics as Record<FontKey, { file: string; widths: number[]; ascent: number; descent: number; bbox: number[] }>)[font.key];
    const bytes = fontBytes(m.file);
    const base = m.file.replace(/\.ttf$/, "").replace(/[^A-Za-z-]/g, "");
    const fileId = add(Buffer.concat([Buffer.from("<< /Length " + bytes.length + " /Length1 " + bytes.length + " >>\nstream\n", "latin1"), bytes, Buffer.from("\nendstream", "latin1")]));
    const descId = add("<< /Type /FontDescriptor /FontName /" + base + " /Flags 32 /FontBBox [" + m.bbox.join(" ") + "] /ItalicAngle 0 /Ascent " + m.ascent + " /Descent " + m.descent + " /CapHeight " + m.ascent + " /StemV 80 /FontFile2 " + fileId + " 0 R >>");
    fontIds.push(add("<< /Type /Font /Subtype /TrueType /BaseFont /" + base + " /FirstChar 32 /LastChar 255 /Widths [" + m.widths.join(" ") + "] /FontDescriptor " + descId + " 0 R /Encoding /WinAnsiEncoding >>"));
  }
  const fontRes = fonts.map((font, index) => "/" + font.name + " " + fontIds[index] + " 0 R").join(" ");
  objects[catalog - 1] = "<< /Type /Catalog /Pages " + pagesId + " 0 R >>";
  objects[pagesId - 1] = "<< /Type /Pages /Kids [" + pageIds.map((id) => id + " 0 R").join(" ") + "] /Count " + pageIds.length + " >>";
  pageIds.forEach((id, index) => {
    objects[id - 1] = "<< /Type /Page /Parent " + pagesId + " 0 R /MediaBox [0 0 595 842] /Contents " + contentIds[index] + " 0 R /Resources << /Font << " + fontRes + " >> >> >>";
  });
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const body = Buffer.concat([Buffer.from(index + 1 + " 0 obj\n", "latin1"), typeof object === "string" ? Buffer.from(object, "latin1") : object, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(body);
    length += body.length;
  });
  let xref = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets) xref += String(offset).padStart(10, "0") + " 00000 n \n";
  xref += "trailer << /Size " + (objects.length + 1) + " /Root " + catalog + " 0 R >>\nstartxref\n" + length + "\n%%EOF";
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}

export function inrPdf(value: number | string): string {
  const n = Number(String(value ?? "").replace(/[,₹\s]/g, "")) || 0;
  return "Rs. " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
