import { cleanItemName } from "./match";
import { readNaturalItem } from "./natural";
import { applySpecEdit, cleanStockProductName, isFillerItemName, readAddIntent, readMultiLineAddItems, setMultiStockReader, stripStockListMarker, type ItemSpec } from "./parse";
import { looseUnit } from "./natural";
import { explicitItemCategory, sanitizeStockCategory } from "./stock-batch";

const RUPEE = "(?:rs\\.?|₹|rupees?|rupes|rupaye?|rupay|rupiya)";

function emptySpec(): ItemSpec {
  return { name: "", unit: "", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };
}

function stripStockIntro(text: string): string {
  let value = text.trim();
  value = value.replace(/^(?:mujhe|muje|mere|mera|hum(?:e|ko)?|please|plz)\s+/i, "");
  value = value.replace(/^(?:(?:stock|item|inventory)\s+)?(?:add|jod(?:o|na)?|daal(?:na|o)?|bana(?:o|na)?|karn?\s+hai|karna\s+hai)\s*/i, "");
  value = value.replace(/^(?:naya|nayi|naye|new)\s+(?:stock|item)?\s*/i, "");
  return value.trim();
}

/** Splits one WhatsApp paragraph into product clauses (Hindi / Hinglish / English). */
export function splitStockProductClauses(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (/\n/.test(normalized)) {
    const lines = normalized.split(/\n/).map((l) => l.trim()).filter(Boolean);
    const intro = readAddIntent(lines[0]!.replace(/\s+/g, " "));
    const body = intro.add ? lines.slice(1) : lines;
    return body.map((line) => stripStockListMarker(line)).filter((line) => line.length > 3);
  }
  const body = stripStockIntro(normalized.replace(/\s+/g, " "));
  if (!body) return [];
  const parts = body.split(/\s+(?:aur|and|,)\s+(?=[\p{L}\p{N}])/iu).map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts : [body];
}

function num(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Total purchase / sale amounts in Hinglish ("pada 20000", "sale karunga 3000 me"). */
function readLineTotals(line: string): { purchaseTotal: number | null; saleTotal: number | null; gstRate: number | null; hsn: string } {
  let rest = " " + line + " ";
  let purchaseTotal: number | null = null;
  let saleTotal: number | null = null;
  let gstRate: number | null = null;
  let hsn = "";
  const hsnM = rest.match(/\bhsn\s*[:=]?\s*(\d{4,8})\b/i);
  if (hsnM) {
    hsn = hsnM[1]!;
    rest = rest.replace(hsnM[0], " ");
  }
  const gstM = rest.match(new RegExp("\\b(?:gst\\s*@?\\s*)?(\\d+(?:\\.\\d+)?)\\s*%\\s*(?:gst)?", "i"));
  if (gstM) {
    gstRate = num(gstM[1]);
    rest = rest.replace(gstM[0], " ");
  }
  const salePatterns = [
    new RegExp("\\b(?:sale|sell|selling|bech(?:na|ne|unga|ungi|enge)?|sele\\s+karunga|beche?nga)\\b[^\\d]{0,40}(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)", "i"),
    new RegExp("\\b(?:mrp|bechne)\\b[^\\d]{0,30}(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)", "i"),
    new RegExp("(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "\\s*(?:me|mein)\\s*$", "i"),
  ];
  for (const pattern of salePatterns) {
    const m = rest.match(pattern);
    if (m) {
      saleTotal = num(m[1]);
      rest = rest.replace(m[0], " ");
      break;
    }
  }
  const purchasePatterns = [
    new RegExp("\\b(?:pada|pade|pad[aei]|kharid(?:a|i|e)?|purchase|cost|liya|liye)\\b[^\\d]{0,40}(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)", "i"),
    new RegExp("\\b(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "?\\s*(?:pada|pade|me\\s+pada)", "i"),
  ];
  for (const pattern of purchasePatterns) {
    const m = rest.match(pattern);
    if (m) {
      purchaseTotal = num(m[1]);
      rest = rest.replace(m[0], " ");
      break;
    }
  }
  return { purchaseTotal, saleTotal, gstRate, hsn };
}

function readQtyUnitPrefix(line: string): { namePart: string; qty: number | null; unit: string } {
  const m = line.trim().match(/^([a-z][\p{L}\p{N}&.'-]*(?:\s+[a-z][\p{L}\p{N}&.'-]*){0,3}?)\s+(\d+(?:\.\d+)?)\s*(pc|pcs|piece|pieces|unit|units|kg|gm|g|ltr|bag|box|pkt)?\b/iu);
  if (m) {
    const unitRaw = m[3] ?? "pcs";
    const unit = looseUnit(unitRaw) || (unitRaw.toLowerCase().startsWith("pc") ? "pcs" : unitRaw);
    return { namePart: m[1]!.trim(), qty: num(m[2]), unit };
  }
  return { namePart: line, qty: null, unit: "" };
}

/** One product clause from a multi-stock message. */
export function readHinglishStockClause(line: string): ItemSpec | null {
  const natural = readNaturalItem(line);
  const totals = readLineTotals(line);
  const head = readQtyUnitPrefix(line);
  let spec = applySpecEdit(emptySpec(), natural ?? {});
  if (head.qty !== null && spec.opening == null) spec = { ...spec, opening: head.qty };
  if (head.unit && !spec.unit) spec = { ...spec, unit: head.unit };
  const rawToken = cleanStockProductName((head.namePart.split(/\s+(?:per|@|\d)/i)[0] ?? head.namePart).trim());
  if (rawToken.length >= 2 && !isFillerItemName(rawToken)) {
    spec.name = rawToken;
  } else if (spec.name) {
    spec.name = cleanStockProductName(spec.name);
  }
  spec.category = explicitItemCategory(line) || sanitizeStockCategory(spec.category || "");
  if (totals.hsn) spec = { ...spec, hsn: totals.hsn, hsnConfirmed: true };
  if (totals.gstRate !== null) spec = { ...spec, gstRate: totals.gstRate };
  const qty = spec.opening ?? 0;
  if (totals.purchaseTotal !== null) {
    spec.purchasePrice = qty > 0 ? Math.round((totals.purchaseTotal / qty) * 100) / 100 : totals.purchaseTotal;
  }
  if (totals.saleTotal !== null) {
    spec.salePrice = qty > 0 ? Math.round((totals.saleTotal / qty) * 100) / 100 : totals.saleTotal;
  }
  if (!spec.unit) spec.unit = "pcs";
  if (!spec.name || spec.name.length < 2 || isFillerItemName(spec.name)) return null;
  if (spec.opening === null && spec.salePrice === null && spec.purchasePrice === null) return null;
  if (spec.opening === null) spec.opening = 0;
  return spec;
}

function scrubBatchCategory(batch: { category: string; specs: ItemSpec[] }): { category: string; specs: ItemSpec[] } {
  const names = batch.specs.map((spec) => spec.name);
  return {
    category: sanitizeStockCategory(batch.category, names),
    specs: batch.specs.map((spec) => ({ ...spec, category: sanitizeStockCategory(spec.category || "", names) })),
  };
}

/** All stock products in one message (newline or inline Hinglish lists). */
export function readMultiStockAdds(text: string): { category: string; specs: ItemSpec[] } | null {
  const multiline = readMultiLineAddItems(text);
  if (multiline && multiline.specs.length >= 2) return scrubBatchCategory(multiline);
  const clauses = splitStockProductClauses(text);
  if (clauses.length < 2) return null;
  const specs: ItemSpec[] = [];
  for (const clause of clauses) {
    const spec = readHinglishStockClause(clause);
    if (spec) specs.push(spec);
  }
  if (specs.length < 2) return null;
  const intro = readAddIntent(text.replace(/\s+/g, " "));
  const names = specs.map((spec) => spec.name);
  const category = intro.add && intro.rest ? sanitizeStockCategory(cleanItemName(intro.rest), names) : "";
  return scrubBatchCategory({ category, specs });
}

export function isFreshMultiStockAdd(text: string): boolean {
  return (readMultiStockAdds(text)?.specs.length ?? 0) >= 2;
}

setMultiStockReader(readMultiStockAdds);