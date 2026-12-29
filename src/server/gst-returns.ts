import "server-only";

import { prisma } from "@/lib/db";
import { LIVE_VOUCHER } from "@/lib/accounting/balances";
import { resolveStateCode } from "@/lib/accounting/states";
import { buildGstr1, buildGstr3b, paiseOf, type Gstr1, type Gstr3b, type ReturnVoucher } from "@/lib/gst/returns";
import { nameKey } from "@/lib/ledger/chart";

/** First and last day of a YYYY-MM return period. */
export function periodRange(period: string): { from: string; to: string } {
  const [year, month] = period.split("-").map(Number);
  const last = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  return { from: period + "-01", to: period + "-" + String(last).padStart(2, "0") };
}

/** The sale, purchase and note vouchers of a period, shaped for the return builders. */
export async function returnVouchers(clientId: string, period: string): Promise<ReturnVoucher[]> {
  const { from, to } = periodRange(period);
  const [vouchers, parties] = await Promise.all([
    prisma.voucherDraft.findMany({
      where: { clientId, ...LIVE_VOUCHER, kind: { in: ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE"] }, voucherDate: { gte: from, lte: to } },
      include: { lines: true },
      orderBy: [{ voucherDate: "asc" }, { voucherNumber: "asc" }],
    }),
    prisma.party.findMany({ where: { clientId }, select: { name: true, gstin: true, state: true } }),
  ]);
  const partyOf = new Map(parties.map((party) => [nameKey(party.name), party]));
  return vouchers
    .filter((voucher) => paiseOf(voucher.amount) > 0)
    .map((voucher) => {
      const party = partyOf.get(nameKey(voucher.partyLedger));
      const cgstPaise = paiseOf(voucher.cgst);
      const sgstPaise = paiseOf(voucher.sgst);
      const igstPaise = paiseOf(voucher.igst);
      const totalPaise = paiseOf(voucher.amount);
      const taxablePaise = paiseOf(voucher.taxable) || totalPaise - cgstPaise - sgstPaise - igstPaise;
      const gstin = (voucher.gstin || party?.gstin || "").toUpperCase();
      return {
        kind: voucher.kind as ReturnVoucher["kind"],
        number: voucher.voucherNumber,
        date: voucher.voucherDate,
        party: voucher.partyLedger,
        gstin: gstin === "UNREGISTERED" ? "" : gstin,
        partyState: party?.state ?? "",
        taxablePaise,
        cgstPaise,
        sgstPaise,
        igstPaise,
        totalPaise,
        lines: voucher.lines.map((line) => ({
          hsn: line.hsn,
          description: line.description,
          quantity: Number(line.quantity) || 0,
          unit: "",
          taxablePaise: paiseOf(line.amount),
          gstRate: Number(line.gstRate) || 0,
        })),
      };
    });
}

export async function gstr1For(clientId: string, period: string): Promise<Gstr1> {
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { gstin: true, businessState: true } });
  const own = resolveStateCode(client?.gstin) || resolveStateCode(client?.businessState);
  const result = buildGstr1(period, await returnVouchers(clientId, period), own);
  if (!own) result.warnings.unshift("Your own GSTIN or state is not set, so sales cannot be split into within-state and other-state correctly.");
  return result;
}

export async function gstr3bFor(clientId: string, period: string): Promise<Gstr3b> {
  return buildGstr3b(period, await returnVouchers(clientId, period));
}
