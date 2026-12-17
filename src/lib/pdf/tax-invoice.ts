import { displayInvoiceDate, formatInr, type InvoiceModel } from "@/lib/invoice/model";

/** A4 tax invoice PDF in the Practiq layout, drawn with the built-in PDF fonts (no external files). */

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
  success: hex("#DCFCE7"),
  onSuccess: hex("#14532D"),
  white: hex("#FFFFFF"),
};
type Font = "F1" | "F2" | "F3" | "F4";
const W = 595;
const H = 842;

function safe(value: string): string {
  return value.replace(/₹/g, "Rs.").replace(/[^\x20-\x7E]/g, " ").replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function width(value: string, size: number, font: Font): number {
  if (font === "F4") return value.length * size * 0.6;
  const factor = font === "F2" ? 0.56 : font === "F3" ? 0.52 : 0.52;
  return value.length * size * factor;
}

class Canvas {
  ops: string[] = [];
  rect(x: number, y: number, w: number, h: number, fill?: Rgb, stroke?: Rgb) {
    if (fill) this.ops.push(fill.join(" ") + " rg");
    if (stroke) this.ops.push(stroke.join(" ") + " RG 0.6 w");
    this.ops.push([x, H - y - h, w, h].map((n) => n.toFixed(2)).join(" ") + " re " + (fill && stroke ? "B" : fill ? "f" : "S"));
  }
  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = C.outline, dash = false) {
    this.ops.push(color.join(" ") + " RG 0.6 w " + (dash ? "[2 2] 0 d " : "") + x1 + " " + (H - y1) + " m " + x2 + " " + (H - y2) + " l S" + (dash ? " [] 0 d" : ""));
  }
  text(x: number, y: number, value: string, size = 9, font: Font = "F1", color: Rgb = C.text, align: "left" | "right" | "center" = "left") {
    if (!value) return;
    const clean = safe(value);
    const w = width(clean, size, font);
    const left = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
    this.ops.push("BT " + color.join(" ") + " rg /" + font + " " + size + " Tf " + left.toFixed(2) + " " + (H - y).toFixed(2) + " Td (" + clean + ") Tj ET");
  }
}

function wrap(value: string, max: number): string[] {
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if ((current + " " + word).trim().length > max) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = (current + " " + word).trim();
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function taxInvoicePdf(model: InvoiceModel): Buffer {
  const c = new Canvas();
  const L = 36;
  const R = W - 36;
  const rs = (value: number) => "Rs. " + formatInr(value);
  c.rect(0, 0, W, 6, C.primary);
  c.rect(0, 6, W, 22, C.low);
  c.text(L, 20, "ORIGINAL FOR RECIPIENT  -  VOUCHER: " + model.number, 7.5, "F2", C.muted);
  c.rect(R - 120, 10, 120, 14, C.success);
  c.text(R - 60, 20, "PRACTIQ VERIFIED INVOICE", 6.5, "F2", C.onSuccess, "center");

  // Seller
  c.rect(L, 42, 38, 38, C.primaryContainer);
  c.text(L + 19, 66, model.seller.initials, 15, "F3", C.white, "center");
  c.text(L + 48, 56, model.seller.name, 17, "F3", C.text);
  let sy = 70;
  const sellerLines = [
    model.seller.address ?? "",
    [model.seller.gstin ? "GSTIN: " + model.seller.gstin : "", model.seller.stateCode ? "State Code: " + model.seller.stateCode + (model.seller.stateName ? " (" + model.seller.stateName + ")" : "") : ""].filter(Boolean).join("  |  "),
    [model.seller.phone, model.seller.email].filter(Boolean).join("  |  "),
  ].filter(Boolean);
  for (const row of sellerLines) {
    c.text(L + 48, sy, row, 8, "F1", C.muted);
    sy += 11;
  }

  // Invoice meta
  const chip = model.title.toUpperCase();
  const chipW = width(chip, 8, "F2") + 16;
  c.rect(R - chipW, 40, chipW, 16, C.primaryContainer);
  c.text(R - chipW / 2, 51, chip, 8, "F2", C.white, "center");
  let my = 70;
  const meta: [string, string][] = [
    ["Invoice No.", model.number],
    ["Invoice Date", displayInvoiceDate(model.date)],
    ["Due Date", model.dueDate ? displayInvoiceDate(model.dueDate) : ""],
    ["Place of Supply", model.placeOfSupply],
  ];
  for (const [label, value] of meta) {
    if (!value) continue;
    c.text(R - 150, my, label, 8, "F1", C.muted);
    c.text(R, my, value, 8, label === "Place of Supply" ? "F2" : "F4", C.text, "right");
    my += 12;
  }
  if (model.statusLabel) {
    const sw = width(model.statusLabel, 7, "F2") + 14;
    c.rect(R - sw, my - 2, sw, 13, C.success);
    c.text(R - sw / 2, my + 7.5, model.statusLabel, 7, "F2", C.onSuccess, "center");
    my += 16;
  }

  // Bill To
  const top = Math.max(sy, my) + 10;
  const buyerLines = [
    model.buyer.address ?? "",
    model.buyer.gstin ? "GSTIN: " + model.buyer.gstin + (model.buyer.stateCode ? "  |  State Code: " + model.buyer.stateCode : "") : "GSTIN: Unregistered",
    [model.buyer.phone, model.buyer.email].filter(Boolean).join("  |  "),
  ].filter(Boolean);
  const boxH = 30 + buyerLines.length * 11;
  c.rect(L, top, 260, boxH, C.low, C.outline);
  c.text(L + 10, top + 13, "BILL TO", 7, "F2", C.muted);
  c.text(L + 10, top + 27, model.buyer.name, 11, "F2", C.text);
  buyerLines.forEach((row, index) => c.text(L + 10, top + 40 + index * 11, row, 8, "F1", C.muted));
  if (model.shipTo) {
    const shipLines = wrap(model.shipTo.replace(/\n/g, " "), 52).slice(0, 4);
    c.rect(L + 272, top, R - L - 272, Math.max(boxH, 30 + shipLines.length * 11), C.low, C.outline);
    c.text(L + 282, top + 13, "SHIP TO", 7, "F2", C.muted);
    shipLines.forEach((row, index) => c.text(L + 282, top + 27 + index * 11, row, 8.5, index === 0 ? "F2" : "F1", C.text));
  }

  // Items
  const inter = model.interState;
  const half = model.rate / 2;
  const cols = inter
    ? [["#", 18, "left"], ["Item Description & HSN/SAC", 175, "left"], ["Qty", 34, "right"], ["Rate", 56, "right"], ["Taxable", 70, "right"], ["IGST " + model.rate + "%", 70, "right"], ["Amount", 100, "right"]]
    : [["#", 18, "left"], ["Item Description & HSN/SAC", 150, "left"], ["Qty", 30, "right"], ["Rate", 52, "right"], ["Taxable", 68, "right"], ["CGST " + half + "%", 60, "right"], ["SGST " + half + "%", 60, "right"], ["Amount", 85, "right"]];
  let ty = top + boxH + 16;
  c.rect(L, ty, R - L, 18, C.container);
  let x = L;
  const edges: { x: number; w: number; align: string }[] = [];
  for (const [label, w, align] of cols as [string, number, string][]) {
    edges.push({ x, w, align });
    c.text(align === "right" ? x + w - 6 : x + 6, ty + 12, label, 7.5, "F2", C.muted, align as "left" | "right");
    x += w;
  }
  ty += 18;
  for (const item of model.items) {
    const values = inter
      ? [String(item.index), item.description, item.quantity || "-", item.rate ? formatInr(Number(item.rate)) : "-", formatInr(item.taxable), formatInr(item.igst), formatInr(item.amount)]
      : [String(item.index), item.description, item.quantity || "-", item.rate ? formatInr(Number(item.rate)) : "-", formatInr(item.taxable), formatInr(item.cgst), formatInr(item.sgst), formatInr(item.amount)];
    values.forEach((value, index) => {
      const edge = edges[index]!;
      if (index === 1) {
        c.text(edge.x + 6, ty + 13, value.slice(0, 40), 8.5, "F2", C.text);
        if (item.hsn) c.text(edge.x + 6, ty + 24, "HSN/SAC: " + item.hsn, 7, "F4", C.muted);
      } else {
        c.text(edge.align === "right" ? edge.x + edge.w - 6 : edge.x + 6, ty + 13, value, 8, index === 0 ? "F1" : "F4", C.text, edge.align as "left" | "right");
      }
    });
    ty += item.hsn ? 30 : 22;
    c.line(L, ty, R, ty);
  }
  c.rect(L, ty, R - L, 18, C.low);
  const footer = inter
    ? ["", "Total", "", "", formatInr(model.totals.taxable), formatInr(model.totals.igst), formatInr(model.totals.taxable + model.totals.igst)]
    : ["", "Total", "", "", formatInr(model.totals.taxable), formatInr(model.totals.cgst), formatInr(model.totals.sgst), formatInr(model.totals.taxable + model.totals.cgst + model.totals.sgst)];
  footer.forEach((value, index) => {
    const edge = edges[index]!;
    c.text(edge.align === "right" ? edge.x + edge.w - 6 : edge.x + 6, ty + 12, value, 8, index === 1 ? "F2" : "F4", C.text, edge.align as "left" | "right");
  });
  c.rect(L, top + boxH + 16, R - L, ty + 18 - (top + boxH + 16), undefined, C.outline);
  ty += 32;

  // Words (left) and totals (right)
  const split = L + (R - L) * (7 / 12);
  c.text(L, ty, "AMOUNT IN WORDS", 7, "F2", C.muted);
  wrap(model.amountInWords, 60).forEach((row, index) => c.text(L, ty + 14 + index * 12, row, 9.5, "F3", C.text));
  if (model.bank) {
    let by = ty + 44;
    c.text(L, by, "BANK & PAYMENT DETAILS", 7, "F2", C.muted);
    by += 13;
    const bankRows: [string, string][] = [["Bank", model.bank.bankName], ["A/c No.", model.bank.bankAccount], ["IFSC", model.bank.bankIfsc], ["UPI ID", model.bank.upiId]];
    for (const [label, value] of bankRows) {
      if (!value) continue;
      c.text(L, by, label, 8, "F1", C.muted);
      c.text(L + 44, by, value, 8, "F4", C.text);
      by += 11;
    }
    if (model.upiQr) {
      const size = model.upiQr.length;
      const side = 62;
      const cell = side / size;
      const qx = split - side - 8;
      const qy = ty + 40;
      c.rect(qx - 3, qy - 3, side + 6, side + 6, C.white, C.outline);
      model.upiQr.forEach((row, r) => row.forEach((dark, col) => {
        if (dark) c.rect(qx + col * cell, qy + r * cell, cell + 0.05, cell + 0.05, C.text);
      }));
      c.text(qx + side / 2, qy + side + 11, "Scan to pay via UPI", 6, "F1", C.muted, "center");
    }
  }
  const tx = split + 12;
  const tw = R - tx;
  const rows: [string, number][] = [["Taxable Value", model.totals.taxable]];
  if (inter) rows.push(["IGST @ " + model.rate + "%", model.totals.igst]);
  else if (model.rate > 0) rows.push(["CGST @ " + half + "%", model.totals.cgst], ["SGST @ " + half + "%", model.totals.sgst]);
  rows.push(["Round Off", model.totals.roundOff]);
  const paidH = model.paid ? 34 : 0;
  const totalsH = rows.length * 13 + 34 + paidH;
  c.rect(tx, ty - 10, tw, totalsH, C.low, C.outline);
  rows.forEach(([label, value], index) => {
    c.text(tx + 10, ty + 4 + index * 13, label, 8.5, "F1", C.muted);
    c.text(R - 10, ty + 4 + index * 13, rs(value), 8.5, "F4", C.text, "right");
  });
  const gy = ty + 4 + rows.length * 13 + 4;
  c.line(tx + 10, gy - 6, R - 10, gy - 6);
  c.text(tx + 10, gy + 8, "Grand Total", 10, "F2", C.text);
  c.text(R - 10, gy + 9, rs(model.totals.grand), 13, "F3", C.primary, "right");
  if (model.paid) {
    c.text(tx + 10, gy + 26, model.paid.label + " (advance / payment)", 8.5, "F1", C.muted);
    c.text(R - 10, gy + 26, rs(model.paid.amount), 8.5, "F4", C.text, "right");
    c.text(tx + 10, gy + 40, "Balance Due", 9.5, "F2", C.text);
    c.text(R - 10, gy + 40, rs(model.paid.balance), 10, "F2", C.text, "right");
  }
  const sigY = ty - 10 + totalsH + 10;
  c.rect(tx, sigY, tw, 56, undefined, C.outline);
  c.text(R - 10, sigY + 16, "For " + model.seller.name, 8.5, "F2", C.text, "right");
  c.line(tx + 10, sigY + 40, R - 10, sigY + 40, C.outline, true);
  c.text(R - 10, sigY + 50, "AUTHORISED SIGNATORY", 6.5, "F2", C.muted, "right");

  const termsY = sigY + 76;
  c.line(L, termsY, R, termsY);
  c.text(L, termsY + 13, "This is a computer-generated invoice.", 8, "F1", C.muted);
  c.text(R, termsY + 13, "E. & O.E.", 8, "F4", C.muted, "right");

  c.rect(0, H - 30, W, 30, C.container);
  c.line(0, H - 30, W, H - 30);
  c.rect(L, H - 22, 14, 14, C.primary);
  c.text(L + 20, H - 11, "Practiq", 11, "F3", C.text);
  c.text(L + 62, H - 11, "-  WhatsApp-first Accounting & Tally Sync", 8, "F1", C.muted);
  if (model.generatedFromWhatsapp) c.text(R, H - 11, "Generated from WhatsApp chat", 7.5, "F4", C.muted, "right");

  return pdfDocument(c.ops.join("\n"));
}

function pdfDocument(stream: string): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 8 0 R >> >> >>",
    "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  const xref = Buffer.byteLength(body);
  body += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets) body += String(offset).padStart(10, "0") + " 00000 n \n";
  body += "trailer << /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF";
  return Buffer.from(body, "latin1");
}
