import { toPaise } from "@/lib/accounting/engine";
import { INDIAN_GST_STATES, resolveStateCode } from "@/lib/accounting/states";

/**
 * GST return working papers built from the books.
 *
 * These are the figures a GSTR-1 and a GSTR-3B are filled from. They are
 * working papers, not a filing: the portal's own offline tool validates the
 * final upload, and input credit eligibility is the accountant's call.
 * Everything is whole paise.
 */

export type ReturnLine = { hsn: string; description: string; quantity: number; unit: string; taxablePaise: number; gstRate: number };

export type ReturnVoucher = {
  kind: "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE";
  number: string;
  date: string;
  party: string;
  /** Party GSTIN, or "" for an unregistered party. */
  gstin: string;
  /** State name or code of the party when there is no GSTIN. */
  partyState: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  lines: ReturnLine[];
};

export type RateRow = { gstRate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };

const B2CL_LIMIT_PAISE = 1_00_000_00;

/**
 * Splits a voucher's taxable value and tax by GST rate. Lines carry the
 * rates; the voucher's own tax totals are the amounts actually charged, so
 * each rate takes its share of them and the last rate absorbs the rounding.
 * A voucher with no usable lines is one row at the rate its totals imply.
 */
export function rateRows(voucher: ReturnVoucher): RateRow[] {
  const tax = voucher.cgstPaise + voucher.sgstPaise + voucher.igstPaise;
  const byRate = new Map<number, number>();
  for (const line of voucher.lines) {
    if (line.taxablePaise > 0) byRate.set(line.gstRate, (byRate.get(line.gstRate) ?? 0) + line.taxablePaise);
  }
  const lineTotal = [...byRate.values()].reduce((sum, value) => sum + value, 0);
  if (byRate.size === 0 || Math.abs(lineTotal - voucher.taxablePaise) > 100) {
    const implied = voucher.taxablePaise > 0 ? Math.round((tax * 1000) / voucher.taxablePaise) / 10 : 0;
    // Snap to a real GST slab when the arithmetic lands within a hair of one.
    const slab = [0, 0.1, 0.25, 1.5, 3, 5, 6, 7.5, 12, 18, 28].find((rate) => Math.abs(rate - implied) < 0.06);
    return [{ gstRate: slab ?? implied, taxablePaise: voucher.taxablePaise, cgstPaise: voucher.cgstPaise, sgstPaise: voucher.sgstPaise, igstPaise: voucher.igstPaise }];
  }
  const rates = [...byRate.entries()].sort((a, b) => a[0] - b[0]);
  const expected = rates.map(([rate, taxable]) => Math.round((taxable * rate) / 100));
  const expectedTotal = expected.reduce((sum, value) => sum + value, 0);
  let left = { c: voucher.cgstPaise, s: voucher.sgstPaise, i: voucher.igstPaise };
  return rates.map(([gstRate, taxablePaise], index) => {
    const last = index === rates.length - 1;
    const share = expectedTotal > 0 ? expected[index]! / expectedTotal : 0;
    const cgstPaise = last ? left.c : Math.round(voucher.cgstPaise * share);
    const sgstPaise = last ? left.s : Math.round(voucher.sgstPaise * share);
    const igstPaise = last ? left.i : Math.round(voucher.igstPaise * share);
    left = { c: left.c - cgstPaise, s: left.s - sgstPaise, i: left.i - igstPaise };
    return { gstRate, taxablePaise, cgstPaise, sgstPaise, igstPaise };
  });
}

/** Two-digit state code of the place of supply: from the GSTIN, else the stated state, else the seller's own. */
export function placeCode(voucher: Pick<ReturnVoucher, "gstin" | "partyState">, ownStateCode: string): string {
  return resolveStateCode(voucher.gstin) || resolveStateCode(voucher.partyState) || ownStateCode;
}

export type Gstr1 = {
  period: string;
  b2b: { gstin: string; party: string; number: string; date: string; placeOfSupply: string; totalPaise: number; rates: RateRow[] }[];
  b2cl: { number: string; date: string; placeOfSupply: string; totalPaise: number; rates: RateRow[] }[];
  b2cs: { placeOfSupply: string; gstRate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[];
  creditNotes: { gstin: string; party: string; number: string; date: string; registered: boolean; totalPaise: number; rates: RateRow[] }[];
  hsn: { hsn: string; description: string; unit: string; quantity: number; gstRate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[];
  documents: { from: string; to: string; count: number };
  totals: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; invoices: number };
  /** Things a person must fix or decide before filing. */
  warnings: string[];
};

export function buildGstr1(period: string, vouchers: ReturnVoucher[], ownStateCode: string): Gstr1 {
  const out: Gstr1 = { period, b2b: [], b2cl: [], b2cs: [], creditNotes: [], hsn: [], documents: { from: "", to: "", count: 0 }, totals: { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, invoices: 0 }, warnings: [] };
  const b2cs = new Map<string, Gstr1["b2cs"][number]>();
  const hsn = new Map<string, Gstr1["hsn"][number]>();
  const numbers: string[] = [];
  let missingHsn = 0;

  for (const voucher of vouchers) {
    if (voucher.kind !== "SALES" && voucher.kind !== "CREDIT_NOTE") continue;
    const sign = voucher.kind === "SALES" ? 1 : -1;
    const rates = rateRows(voucher);
    const pos = placeCode(voucher, ownStateCode);
    out.totals.taxablePaise += sign * voucher.taxablePaise;
    out.totals.cgstPaise += sign * voucher.cgstPaise;
    out.totals.sgstPaise += sign * voucher.sgstPaise;
    out.totals.igstPaise += sign * voucher.igstPaise;

    if (voucher.kind === "CREDIT_NOTE") {
      out.creditNotes.push({ gstin: voucher.gstin, party: voucher.party, number: voucher.number, date: voucher.date, registered: Boolean(voucher.gstin), totalPaise: voucher.totalPaise, rates });
    } else {
      out.totals.invoices += 1;
      numbers.push(voucher.number);
      if (voucher.gstin) {
        out.b2b.push({ gstin: voucher.gstin, party: voucher.party, number: voucher.number, date: voucher.date, placeOfSupply: pos, totalPaise: voucher.totalPaise, rates });
      } else if (pos !== ownStateCode && voucher.totalPaise > B2CL_LIMIT_PAISE) {
        out.b2cl.push({ number: voucher.number, date: voucher.date, placeOfSupply: pos, totalPaise: voucher.totalPaise, rates });
      }
    }
    // Unregistered sales that are not B2C-large, and credit notes against them, net into the B2C-small summary.
    const large = voucher.kind === "SALES" && !voucher.gstin && pos !== ownStateCode && voucher.totalPaise > B2CL_LIMIT_PAISE;
    if (!voucher.gstin && !large) {
      for (const rate of rates) {
        const key = pos + "|" + rate.gstRate;
        const row = b2cs.get(key) ?? { placeOfSupply: pos, gstRate: rate.gstRate, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
        row.taxablePaise += sign * rate.taxablePaise;
        row.cgstPaise += sign * rate.cgstPaise;
        row.sgstPaise += sign * rate.sgstPaise;
        row.igstPaise += sign * rate.igstPaise;
        b2cs.set(key, row);
      }
    }
    if (!voucher.gstin && !voucher.partyState && voucher.cgstPaise + voucher.sgstPaise + voucher.igstPaise > 0) {
      out.warnings.push(voucher.number + ": party state not recorded, counted as a sale within " + (INDIAN_GST_STATES[ownStateCode] ?? "your state") + ".");
    }

    // HSN summary: each line takes the tax of its own rate in proportion to its value.
    const taxableAtRate = new Map(rates.map((rate) => [rate.gstRate, rate]));
    const usable = voucher.lines.filter((line) => line.taxablePaise > 0);
    const lines = usable.length && Math.abs(usable.reduce((sum, line) => sum + line.taxablePaise, 0) - voucher.taxablePaise) <= 100 ? usable : [];
    if (lines.length === 0 || lines.some((line) => !line.hsn)) missingHsn += 1;
    for (const line of lines) {
      const rate = taxableAtRate.get(line.gstRate);
      const share = rate && rate.taxablePaise > 0 ? line.taxablePaise / rate.taxablePaise : 0;
      const key = (line.hsn || "(no HSN)") + "|" + line.gstRate + "|" + line.unit.toUpperCase();
      const row = hsn.get(key) ?? { hsn: line.hsn || "(no HSN)", description: line.description, unit: line.unit.toUpperCase(), quantity: 0, gstRate: line.gstRate, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      row.quantity += sign * line.quantity;
      row.taxablePaise += sign * line.taxablePaise;
      row.cgstPaise += sign * Math.round((rate?.cgstPaise ?? 0) * share);
      row.sgstPaise += sign * Math.round((rate?.sgstPaise ?? 0) * share);
      row.igstPaise += sign * Math.round((rate?.igstPaise ?? 0) * share);
      hsn.set(key, row);
    }
  }
  out.b2cs = [...b2cs.values()].filter((row) => row.taxablePaise !== 0).sort((a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.gstRate - b.gstRate);
  out.hsn = [...hsn.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.gstRate - b.gstRate);
  const sorted = [...numbers].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  out.documents = { from: sorted[0] ?? "", to: sorted[sorted.length - 1] ?? "", count: numbers.length };
  if (missingHsn > 0) out.warnings.push(missingHsn + " invoice(s) have a line without an HSN code, or no item lines. The HSN summary is incomplete until they are fixed.");
  const repeated = sorted.filter((number, index) => index > 0 && number === sorted[index - 1]);
  if (repeated.length) out.warnings.push("Invoice number used more than once: " + [...new Set(repeated)].join(", ") + ".");
  return out;
}

export type Gstr3b = {
  period: string;
  /** 3.1(a) Outward taxable supplies, net of credit notes. */
  outward: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
  /** 4(A)(5) All other ITC, from purchases net of debit notes, before any eligibility adjustment. */
  itc: { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
  /** Tax payable in cash after setting ITC off in the order the law allows. */
  payable: { cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number };
  /** ITC left over to carry forward. */
  carryForward: { cgstPaise: number; sgstPaise: number; igstPaise: number };
  warnings: string[];
};

/**
 * Sets input credit off against output tax in the statutory order:
 * IGST credit against IGST, then CGST, then SGST; CGST credit against CGST
 * then IGST; SGST credit against SGST then IGST. CGST credit is never used
 * for SGST or the other way round.
 */
export function setOff(output: { c: number; s: number; i: number }, credit: { c: number; s: number; i: number }) {
  const due = { ...output };
  const left = { ...credit };
  const offset = (from: "c" | "s" | "i", against: "c" | "s" | "i") => {
    const amount = Math.max(0, Math.min(left[from], due[against]));
    left[from] -= amount;
    due[against] -= amount;
  };
  offset("i", "i");
  offset("i", "c");
  offset("i", "s");
  offset("c", "c");
  offset("c", "i");
  offset("s", "s");
  offset("s", "i");
  return { due, left };
}

export function buildGstr3b(period: string, vouchers: ReturnVoucher[]): Gstr3b {
  const outward = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  const itc = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  let unregisteredPurchaseTax = 0;
  for (const voucher of vouchers) {
    const target = voucher.kind === "SALES" || voucher.kind === "CREDIT_NOTE" ? outward : itc;
    const sign = voucher.kind === "SALES" || voucher.kind === "PURCHASE" ? 1 : -1;
    target.taxablePaise += sign * voucher.taxablePaise;
    target.cgstPaise += sign * voucher.cgstPaise;
    target.sgstPaise += sign * voucher.sgstPaise;
    target.igstPaise += sign * voucher.igstPaise;
    if (voucher.kind === "PURCHASE" && !voucher.gstin) unregisteredPurchaseTax += voucher.cgstPaise + voucher.sgstPaise + voucher.igstPaise;
  }
  const clamp = (value: number) => Math.max(0, value);
  const { due, left } = setOff(
    { c: clamp(outward.cgstPaise), s: clamp(outward.sgstPaise), i: clamp(outward.igstPaise) },
    { c: clamp(itc.cgstPaise), s: clamp(itc.sgstPaise), i: clamp(itc.igstPaise) },
  );
  const warnings = ["Input credit is shown as recorded in purchases. Blocked credits and GSTR-2B mismatches are not removed: check eligibility before filing."];
  if (unregisteredPurchaseTax > 0) {
    warnings.push("Purchases without the supplier's GSTIN carry Rs " + (unregisteredPurchaseTax / 100).toFixed(2) + " of tax. Credit cannot be claimed on those until the GSTIN is recorded.");
  }
  return {
    period,
    outward,
    itc,
    payable: { cgstPaise: due.c, sgstPaise: due.s, igstPaise: due.i, totalPaise: due.c + due.s + due.i },
    carryForward: { cgstPaise: left.c, sgstPaise: left.s, igstPaise: left.i },
    warnings,
  };
}

/** Reads the header figures of a stored voucher into paise. */
export function paiseOf(value: string | number | null | undefined): number {
  return value === null || value === undefined || value === "" ? 0 : toPaise(value);
}
