import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { indiaDate } from "@/lib/desk/nlu";
import { readPeriod } from "@/lib/desk/period";
import { allocateBillsFifo, round2 } from "@/lib/accounting/engine";
import { isFixedAssetLedger } from "@/lib/accounting/transaction-flow";
import { alignedBlock, clip } from "@/lib/desk/table";

export type AccountingReportKind =
  | "daybook"
  | "cash_balance"
  | "bank_balance"
  | "party_ledger"
  | "receivables"
  | "payables"
  | "stock"
  | "profit_loss"
  | "balance_sheet"
  | "gst_summary"
  | "daily_summary";

function inr(n: number): string {
  const abs = Math.abs(round2(n));
  const sign = n < -0.005 ? "-" : "";
  return sign + "Rs " + abs.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function istTimestamp(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dd = String(ist.getUTCDate()).padStart(2, "0");
  const mon = months[ist.getUTCMonth()];
  const yyyy = ist.getUTCFullYear();
  const hh = String(ist.getUTCHours()).padStart(2, "0");
  const mm = String(ist.getUTCMinutes()).padStart(2, "0");
  return dd + " " + mon + " " + yyyy + ", " + hh + ":" + mm + " IST";
}

function trustFooter(now: Date = new Date()): string {
  return "Taxone Books se liya gaya, " + istTimestamp(now) + " tak.";
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso + "T00:00:00Z").getTime();
  const b = new Date(toIso + "T00:00:00Z").getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86400000));
}

function resolvePeriod(text: string, now: Date, defaultToday = false): { from: string; to: string; label: string } {
  const asked = readPeriod(text, now);
  if (asked) {
    return { from: asked.from, to: asked.to, label: asked.label };
  }
  const today = indiaDate(now);
  if (defaultToday) {
    return { from: today, to: today, label: "Aaj (" + today + ")" };
  }
  const [y, m] = today.split("-").map(Number) as [number, number];
  const start = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { from: start, to: end, label: "Is mahine (" + start + " se " + end + ")" };
}

export type AuditLogInput = {
  workspaceId: string;
  clientId?: string | null;
  actor: string;
  action: string;
  voucherId?: string | null;
  voucherNumber?: string;
  waMessageId?: string | null;
  rawMessage?: string;
  payload?: Prisma.InputJsonValue;
  result?: string;
};

export function auditLogData(input: AuditLogInput) {
  return {
    workspaceId: input.workspaceId,
    clientId: input.clientId ?? null,
    actor: input.actor,
    action: input.action,
    voucherId: input.voucherId ?? null,
    voucherNumber: input.voucherNumber ?? "",
    waMessageId: input.waMessageId ?? null,
    rawMessage: (input.rawMessage ?? "").slice(0, 500),
    payload: input.payload,
    result: input.result ?? "OK",
  };
}

/**
 * Records an immutable entry in AccountingAuditLog. Pass the transaction client when the
 * voucher is written in a transaction: there the audit row must fail the whole save rather
 * than be dropped, so a committed entry can never end up with no audit trail.
 */
export async function recordAuditLog(input: AuditLogInput, tx?: Prisma.TransactionClient): Promise<void> {
  if (tx) {
    await tx.accountingAuditLog.create({ data: auditLogData(input) });
    return;
  }
  await prisma.accountingAuditLog.create({ data: auditLogData(input) }).catch((err) => {
    console.warn("[audit] could not write AccountingAuditLog:", err instanceof Error ? err.message : err);
  });
}

/** Checks if any touched stock items dropped to or below their lowStock threshold. */
export async function checkLowStockAlerts(clientId: string, itemIds?: string[]): Promise<string[]> {
  const items = await prisma.stockItem.findMany({
    where: {
      clientId,
      lowStock: { gt: 0 },
      ...(itemIds && itemIds.length ? { id: { in: itemIds } } : {}),
    },
    include: { moves: { select: { type: true, qty: true } } },
  });
  const alerts: string[] = [];
  for (const item of items) {
    let qty = Number(item.openingStock);
    for (const m of item.moves) {
      const q = Number(m.qty);
      if (m.type === "IN" || m.type === "PURCHASE") qty += q;
      else if (m.type === "OUT" || m.type === "SALE") qty -= q;
      else if (m.type === "ADJUST") qty += q;
    }
    const low = Number(item.lowStock);
    if (qty <= low) {
      alerts.push("Low stock alert: " + item.name + " ab sirf " + round2(qty) + " " + item.unit + " bacha hai (limit: " + round2(low) + ").");
    }
  }
  return alerts;
}

/** Computes Cash and Bank closing balances directly from Taxone Books (vouchers + money entries). */
export async function computeCashAndBankBalances(clientId: string): Promise<{ cash: number; bank: number }> {
  const [vouchers, money] = await Promise.all([
    prisma.voucherDraft.findMany({
      where: { clientId, status: { not: "CANCELLED" } },
      select: { kind: true, amount: true, accountLedger: true, partyLedger: true, ledgerEntries: true },
    }),
    prisma.moneyEntry.findMany({
      where: { clientId },
      select: { type: true, amount: true, mode: true },
    }),
  ]);

  let cash = 0;
  let bank = 0;

  for (const v of vouchers) {
    const amt = Number(v.amount || 0);
    if (!Number.isFinite(amt) || amt <= 0) continue;

    // Prefer exact double-entry lines when recorded
    if (Array.isArray(v.ledgerEntries) && v.ledgerEntries.length > 0) {
      for (const rawLine of v.ledgerEntries as Array<{ ledger?: string; side?: string; amount?: number }>) {
        const ledger = String(rawLine.ledger ?? "").toLowerCase();
        const val = Number(rawLine.amount ?? 0);
        const sign = rawLine.side === "DR" ? 1 : -1;
        if (/cash/.test(ledger)) cash += sign * val;
        else if (/bank|hdfc|sbi|icici|axis|kotak|upi/.test(ledger)) bank += sign * val;
      }
      continue;
    }

    const acct = (v.accountLedger || "").toLowerCase();
    const isBank = /bank|upi|neft|rtgs|cheque/.test(acct);
    const isCash = /cash/.test(acct);
    if (v.kind === "RECEIPT") {
      if (isBank) bank += amt;
      else cash += amt;
    } else if (v.kind === "PAYMENT") {
      if (isBank) bank -= amt;
      else cash -= amt;
    } else if (v.kind === "CONTRA") {
      const to = (v.partyLedger || "").toLowerCase();
      if (/cash/.test(to) && isBank) {
        cash += amt;
        bank -= amt;
      } else if (/bank/.test(to) && isCash) {
        bank += amt;
        cash -= amt;
      }
    }
  }

  for (const m of money) {
    const amt = Number(m.amount || 0);
    const sign = m.type === "INCOME" ? 1 : -1;
    if (/bank|upi/i.test(m.mode || "")) bank += sign * amt;
    else cash += sign * amt;
  }

  return { cash: round2(cash), bank: round2(bank) };
}

/** Computes pending bills for a party (for FIFO adjustment on Receipt/Payment). */
export async function getPartyPendingBills(
  clientId: string,
  partyName: string,
  kind: "SALES" | "PURCHASE",
): Promise<{ pendingBills: { id: string; voucherNumber: string; voucherDate: string; pendingAmount: number }[]; netBalance: number }> {
  const vouchers = await prisma.voucherDraft.findMany({
    where: {
      clientId,
      status: { not: "CANCELLED" },
      partyLedger: { equals: partyName, mode: "insensitive" },
    },
    orderBy: { voucherDate: "asc" },
    select: { id: true, kind: true, voucherNumber: true, voucherDate: true, amount: true },
  });

  const bills: { id: string; voucherNumber: string; voucherDate: string; amount: number }[] = [];
  let settledTotal = 0;

  for (const v of vouchers) {
    const amt = Number(v.amount || 0);
    if (v.kind === kind) {
      bills.push({ id: v.id, voucherNumber: v.voucherNumber, voucherDate: v.voucherDate, amount: amt });
    } else if (kind === "SALES" && (v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE")) {
      settledTotal += amt;
    } else if (kind === "PURCHASE" && (v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE")) {
      settledTotal += amt;
    }
  }

  let creditPool = round2(settledTotal);
  const pendingBills: { id: string; voucherNumber: string; voucherDate: string; pendingAmount: number }[] = [];
  let netBalance = 0;

  for (const b of bills) {
    const used = Math.min(creditPool, b.amount);
    creditPool = round2(creditPool - used);
    const pending = round2(b.amount - used);
    if (pending > 0.005) {
      pendingBills.push({ id: b.id, voucherNumber: b.voucherNumber, voucherDate: b.voucherDate, pendingAmount: pending });
      netBalance = round2(netBalance + pending);
    }
  }
  if (creditPool > 0.005) {
    netBalance = round2(netBalance - creditPool);
  }

  return { pendingBills, netBalance };
}

/** Generates a concise, WhatsApp-friendly report directly from Taxone Books. */
export async function generateAccountingReport(input: {
  clientId: string;
  kind: AccountingReportKind;
  text: string;
  party?: string | null;
  role?: "owner" | "staff" | "accountant";
  now?: Date;
}): Promise<string> {
  const now = input.now ?? new Date();
  const today = indiaDate(now);
  const role = input.role ?? "owner";

  // Role restriction per Section 5: Staff cannot view P&L or Balance Sheet
  if (role === "staff" && (input.kind === "profit_loss" || input.kind === "balance_sheet")) {
    return "Profit & Loss aur Balance Sheet sirf Owner ya Accountant role ke liye available hain.";
  }

  if (input.kind === "daybook") {
    const period = resolvePeriod(input.text, now, true);
    const [vouchers, money] = await Promise.all([
      prisma.voucherDraft.findMany({
        where: { clientId: input.clientId, status: { not: "CANCELLED" }, voucherDate: { gte: period.from, lte: period.to } },
        orderBy: { createdAt: "desc" },
        take: 15,
      }),
      prisma.moneyEntry.findMany({
        where: { clientId: input.clientId, entryDate: { gte: period.from, lte: period.to } },
        orderBy: { createdAt: "desc" },
        take: 15,
      }),
    ]);

    let sales = 0;
    let purchases = 0;
    let receipts = 0;
    let payments = 0;
    let contra = 0;
    for (const v of vouchers) {
      const a = Number(v.amount || 0);
      if (v.kind === "SALES") sales += a;
      else if (v.kind === "PURCHASE") purchases += a;
      else if (v.kind === "RECEIPT") receipts += a;
      else if (v.kind === "PAYMENT") payments += a;
      else if (v.kind === "CONTRA") contra += a;
    }
    for (const m of money) {
      const a = Number(m.amount || 0);
      if (m.type === "INCOME") receipts += a;
      else payments += a;
    }

    const lines = [
      "Day Book (" + period.label + ")",
      "Sales: " + inr(sales) + " | Purchase: " + inr(purchases),
      "Receipts: " + inr(receipts) + " | Payments: " + inr(payments) + (contra > 0 ? " | Contra: " + inr(contra) : ""),
    ];
    const recent = [
      ...vouchers.slice(0, 8).map((v) => "• " + v.voucherDate + " | " + v.kind + " | " + v.partyLedger + " — " + inr(Number(v.amount || 0))),
      ...money.slice(0, 5).map((m) => "• " + m.entryDate + " | " + m.type + " | " + m.category + " — " + inr(Number(m.amount || 0))),
    ].slice(0, 10);
    if (recent.length) {
      lines.push("", "Recent entries:", ...recent);
    } else {
      lines.push("", "Is period me koi entry nahi hai.");
    }
    lines.push("", trustFooter(now));
    return lines.join("\n");
  }

  if (input.kind === "cash_balance") {
    const { cash } = await computeCashAndBankBalances(input.clientId);
    const lines = ["Cash Balance: " + inr(cash)];
    if (cash < 0) {
      lines.push("Alert: Cash balance negative dikha raha hai. Kripya cash receipts / opening cash check karein.");
    }
    lines.push("", trustFooter(now));
    return lines.join("\n");
  }

  if (input.kind === "bank_balance") {
    const { bank } = await computeCashAndBankBalances(input.clientId);
    return [
      "Bank Balance (Books): " + inr(bank),
      "(Note: Ye Taxone Books ka balance hai, actual bank statement se alag ho sakta hai.)",
      "",
      trustFooter(now),
    ].join("\n");
  }

  if (input.kind === "party_ledger") {
    const partyQuery = (input.party ?? "").trim();
    if (!partyQuery) {
      return "Kis party ka ledger dekhna hai? Naam likhiye, jaise: Ramesh Traders ka kitna baki hai";
    }
    const vouchers = await prisma.voucherDraft.findMany({
      where: {
        clientId: input.clientId,
        status: { not: "CANCELLED" },
        partyLedger: { contains: partyQuery, mode: "insensitive" },
      },
      orderBy: { voucherDate: "desc" },
      take: 100,
    });
    if (!vouchers.length) {
      return partyQuery + " ke naam se koi entry nahi mili.\n\n" + trustFooter(now);
    }
    const canonicalName = vouchers[0].partyLedger;
    let debit = 0;
    let credit = 0;
    for (const v of vouchers) {
      const a = Number(v.amount || 0);
      if (v.kind === "SALES" || v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE") debit += a;
      else if (v.kind === "PURCHASE" || v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") credit += a;
    }
    const net = round2(debit - credit);
    const statusText = net > 0.005 ? "Lena (Receivable): " + inr(net) : net < -0.005 ? "Dena (Payable): " + inr(Math.abs(net)) : "Hisab barabar (Rs 0)";
    const { pendingBills } = await getPartyPendingBills(input.clientId, canonicalName, net >= 0 ? "SALES" : "PURCHASE");
    const lines = [
      "Party Ledger: " + canonicalName,
      "Closing Balance: " + statusText,
    ];
    if (pendingBills.length) {
      lines.push("Pending bills: " + pendingBills.slice(0, 5).map((b) => b.voucherNumber + " (" + inr(b.pendingAmount) + ")").join(", "));
    }
    lines.push("", "Last 5 entries:");
    for (const v of vouchers.slice(0, 5)) {
      lines.push("• " + v.voucherDate + " | " + v.kind + " " + v.voucherNumber + " — " + inr(Number(v.amount || 0)));
    }
    lines.push("", trustFooter(now));
    return lines.join("\n");
  }

  if (input.kind === "receivables" || input.kind === "payables") {
    const wantReceivables = input.kind === "receivables";
    const vouchers = await prisma.voucherDraft.findMany({
      where: { clientId: input.clientId, status: { not: "CANCELLED" } },
      select: { kind: true, partyLedger: true, amount: true, voucherDate: true, dueDate: true },
    });

    const byParty = new Map<string, { net: number; oldestDate: string; dueDate: string }>();
    for (const v of vouchers) {
      if (!v.partyLedger || v.kind === "CONTRA" || v.kind === "JOURNAL") continue;
      const key = v.partyLedger.trim();
      const cur = byParty.get(key) ?? { net: 0, oldestDate: v.voucherDate, dueDate: v.dueDate || "" };
      const a = Number(v.amount || 0);
      if (v.kind === "SALES" || v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE") cur.net += a;
      else if (v.kind === "PURCHASE" || v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") cur.net -= a;
      if (v.voucherDate < cur.oldestDate) cur.oldestDate = v.voucherDate;
      if (v.dueDate && (!cur.dueDate || v.dueDate < cur.dueDate)) cur.dueDate = v.dueDate;
      byParty.set(key, cur);
    }

    const rows = Array.from(byParty.entries())
      .map(([party, info]) => ({
        party,
        amount: wantReceivables ? round2(info.net) : round2(-info.net),
        ageDays: daysBetween(info.oldestDate, today),
        dueDate: info.dueDate,
      }))
      .filter((r) => r.amount > 0.005)
      .sort((a, b) => b.amount - a.amount);

    const total = rows.reduce((s, r) => s + r.amount, 0);
    let b0 = 0;
    let b31 = 0;
    let b60 = 0;
    for (const r of rows) {
      if (r.ageDays <= 30) b0 += r.amount;
      else if (r.ageDays <= 60) b31 += r.amount;
      else b60 += r.amount;
    }

    const title = wantReceivables ? "Bills Receivable (Lena / Sundry Debtors)" : "Bills Payable (Dena / Sundry Creditors)";
    const lines = [
      title,
      "Total: " + inr(total) + " (" + rows.length + " parties)",
      "Ageing: 0-30d: " + inr(b0) + " | 31-60d: " + inr(b31) + " | 60+d: " + inr(b60),
    ];
    if (rows.length) {
      const top = rows.slice(0, 10);
      lines.push("", "*Top " + top.length + " parties*");
      lines.push(alignedBlock(top.map((r) => [clip(r.party, 16), inr(r.amount)]), ["left", "right"]));
      const late = top.filter((r) => r.ageDays > 30);
      if (late.length) {
        lines.push("", "⚠️ 30 din se zyada purana: " + late.map((r) => clip(r.party, 16) + " (" + r.ageDays + "d)").join(", "));
      }
    } else {
      lines.push("", wantReceivables ? "Kisi se koi baki lena nahi hai." : "Kisi ko koi baki dena nahi hai.");
    }
    lines.push("", trustFooter(now));
    return lines.join("\n");
  }

  if (input.kind === "stock") {
    const items = await prisma.stockItem.findMany({
      where: { clientId: input.clientId },
      include: { moves: { select: { type: true, qty: true } } },
      orderBy: { name: "asc" },
    });
    if (!items.length) {
      return "Abhi koi stock item register nahi hai. Item add karne ke liye likhein: item add Basmati Rice 90 kg\n\n" + trustFooter(now);
    }
    let totalValue = 0;
    const rows = items.map((item) => {
      let qty = Number(item.openingStock);
      for (const m of item.moves) {
        const q = Number(m.qty);
        if (m.type === "IN" || m.type === "PURCHASE") qty += q;
        else if (m.type === "OUT" || m.type === "SALE") qty -= q;
        else if (m.type === "ADJUST") qty += q;
      }
      const rate = Number(item.purchasePrice) || Number(item.salePrice) || 0;
      const val = round2(Math.max(0, qty) * rate);
      totalValue += val;
      const low = Number(item.lowStock) > 0 && qty <= Number(item.lowStock);
      return { name: item.name, qty: round2(qty), unit: item.unit, val, low };
    });
    const lowCount = rows.filter((r) => r.low).length;
    const lines = [
      "Stock Summary (" + rows.length + " items)",
      "Total Stock Value: " + inr(totalValue) + (lowCount > 0 ? " | Low Stock: " + lowCount + " items" : ""),
      "",
      alignedBlock(
        rows.slice(0, 10).map((r) => [clip(r.name, 14) + (r.low ? " ⚠️" : ""), r.qty + " " + r.unit, r.val > 0 ? inr(r.val) : ""]),
        ["left", "left", "right"],
      ),
      "",
      trustFooter(now),
    ];
    return lines.join("\n");
  }

  if (input.kind === "profit_loss") {
    const period = resolvePeriod(input.text, now, false);
    const [vouchers, money] = await Promise.all([
      prisma.voucherDraft.findMany({
        where: { clientId: input.clientId, status: { not: "CANCELLED" }, voucherDate: { gte: period.from, lte: period.to } },
      }),
      prisma.moneyEntry.findMany({
        where: { clientId: input.clientId, entryDate: { gte: period.from, lte: period.to } },
      }),
    ]);

    let sales = 0;
    let salesReturn = 0;
    let purchases = 0;
    let purchaseReturn = 0;
    let fixedAssets = 0;
    for (const v of vouchers) {
      const base = Number(v.taxable || v.amount || 0);
      if (v.kind === "SALES") sales += base;
      else if (v.kind === "CREDIT_NOTE") salesReturn += base;
      else if (v.kind === "PURCHASE" && isFixedAssetLedger(v.accountLedger)) fixedAssets += base;
      else if (v.kind === "PURCHASE") purchases += base;
      else if (v.kind === "DEBIT_NOTE") purchaseReturn += base;
    }
    let otherIncome = 0;
    let expenses = 0;
    for (const m of money) {
      const a = Number(m.amount || 0);
      if (m.type === "INCOME") otherIncome += a;
      else expenses += a;
    }

    const netSales = round2(sales - salesReturn);
    const netPurchases = round2(purchases - purchaseReturn);
    const grossProfit = round2(netSales - netPurchases);
    const netProfit = round2(grossProfit + otherIncome - expenses);

    return [
      "Profit & Loss Summary (" + period.label + ")",
      "Net Sales (taxable): " + inr(netSales),
      "Net Purchases (taxable): " + inr(netPurchases),
      ...(fixedAssets > 0 ? ["Fixed Assets bought (business use, not stock, not in profit): " + inr(fixedAssets)] : []),
      "Gross Profit: " + inr(grossProfit),
      "Other Income: " + inr(otherIncome),
      "Expenses: " + inr(expenses),
      "Net " + (netProfit >= 0 ? "Profit" : "Loss") + ": " + inr(Math.abs(netProfit)),
      "",
      trustFooter(now),
    ].join("\n");
  }

  if (input.kind === "balance_sheet") {
    const [{ cash, bank }, vouchers, items] = await Promise.all([
      computeCashAndBankBalances(input.clientId),
      prisma.voucherDraft.findMany({ where: { clientId: input.clientId, status: { not: "CANCELLED" } } }),
      prisma.stockItem.findMany({ where: { clientId: input.clientId }, include: { moves: { select: { type: true, qty: true } } } }),
    ]);

    const partyNet = new Map<string, number>();
    let outputGst = 0;
    let inputGst = 0;
    for (const v of vouchers) {
      const amt = Number(v.amount || 0);
      const gstAmt = Number(v.cgst || 0) + Number(v.sgst || 0) + Number(v.igst || 0);
      if (v.kind === "SALES") outputGst += gstAmt;
      else if (v.kind === "CREDIT_NOTE") outputGst -= gstAmt;
      else if (v.kind === "PURCHASE") inputGst += gstAmt;
      else if (v.kind === "DEBIT_NOTE") inputGst -= gstAmt;

      if (v.partyLedger && v.kind !== "CONTRA" && v.kind !== "JOURNAL") {
        const cur = partyNet.get(v.partyLedger) ?? 0;
        if (v.kind === "SALES" || v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE") partyNet.set(v.partyLedger, cur + amt);
        else if (v.kind === "PURCHASE" || v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") partyNet.set(v.partyLedger, cur - amt);
      }
    }

    let receivables = 0;
    let payables = 0;
    for (const net of partyNet.values()) {
      if (net > 0.005) receivables += net;
      else if (net < -0.005) payables += -net;
    }

    let fixedAssetValue = 0;
    for (const v of vouchers) {
      if (v.kind === "PURCHASE" && isFixedAssetLedger(v.accountLedger)) fixedAssetValue += Number(v.taxable || v.amount || 0);
      if (v.kind === "DEBIT_NOTE" && isFixedAssetLedger(v.accountLedger)) fixedAssetValue -= Number(v.taxable || v.amount || 0);
    }
    fixedAssetValue = round2(Math.max(0, fixedAssetValue));

    let stockValue = 0;
    for (const item of items) {
      let qty = Number(item.openingStock);
      for (const m of item.moves) {
        const q = Number(m.qty);
        if (m.type === "IN" || m.type === "PURCHASE") qty += q;
        else if (m.type === "OUT" || m.type === "SALE") qty -= q;
        else if (m.type === "ADJUST") qty += q;
      }
      const rate = Number(item.purchasePrice) || Number(item.salePrice) || 0;
      stockValue += Math.max(0, qty) * rate;
    }

    const netGstPayable = Math.max(0, round2(outputGst - inputGst));
    const totalAssets = round2(cash + bank + receivables + stockValue + fixedAssetValue);
    const totalLiabilities = round2(payables + netGstPayable);
    const capital = round2(totalAssets - totalLiabilities);

    return [
      "Balance Sheet Summary (as on " + today + ")",
      "Assets:",
      "• Cash: " + inr(cash) + " | Bank: " + inr(bank),
      "• Receivables (Debtors): " + inr(receivables),
      "• Closing Stock: " + inr(stockValue),
      ...(fixedAssetValue > 0 ? ["• Fixed Assets (business use): " + inr(fixedAssetValue)] : []),
      "Total Assets: " + inr(totalAssets),
      "",
      "Liabilities & Capital:",
      "• Payables (Creditors): " + inr(payables),
      "• Net GST Payable: " + inr(netGstPayable),
      "• Net Capital / Reserves: " + inr(capital),
      "",
      trustFooter(now),
    ].join("\n");
  }

  if (input.kind === "gst_summary") {
    const period = resolvePeriod(input.text, now, false);
    const vouchers = await prisma.voucherDraft.findMany({
      where: {
        clientId: input.clientId,
        status: { not: "CANCELLED" },
        kind: { in: ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE"] },
        voucherDate: { gte: period.from, lte: period.to },
      },
    });
    let outCgst = 0;
    let outSgst = 0;
    let outIgst = 0;
    let inCgst = 0;
    let inSgst = 0;
    let inIgst = 0;
    for (const v of vouchers) {
      const c = Number(v.cgst || 0);
      const s = Number(v.sgst || 0);
      const i = Number(v.igst || 0);
      if (v.kind === "SALES") {
        outCgst += c; outSgst += s; outIgst += i;
      } else if (v.kind === "CREDIT_NOTE") {
        outCgst -= c; outSgst -= s; outIgst -= i;
      } else if (v.kind === "PURCHASE") {
        inCgst += c; inSgst += s; inIgst += i;
      } else if (v.kind === "DEBIT_NOTE") {
        inCgst -= c; inSgst -= s; inIgst -= i;
      }
    }
    const totalOut = round2(outCgst + outSgst + outIgst);
    const totalIn = round2(inCgst + inSgst + inIgst);
    const netPayable = round2(totalOut - totalIn);

    return [
      "GST Summary (" + period.label + ")",
      "Output GST (Sales): " + inr(totalOut) + " (CGST " + inr(outCgst) + ", SGST " + inr(outSgst) + ", IGST " + inr(outIgst) + ")",
      "Input ITC (Purchase): " + inr(totalIn) + " (CGST " + inr(inCgst) + ", SGST " + inr(inSgst) + ", IGST " + inr(inIgst) + ")",
      (netPayable >= 0 ? "Estimated Net GST Payable: " : "Estimated Excess ITC Credit: ") + inr(Math.abs(netPayable)),
      "(Note: Ye books ka anumaan hai. Final GSTR-1/3B filing aur ITC eligibility CA / GST portal se confirm karein.)",
      "",
      trustFooter(now),
    ].join("\n");
  }

  // daily_summary
  const [dayVouchers, dayMoney, { cash, bank }, allVouchers] = await Promise.all([
    prisma.voucherDraft.findMany({ where: { clientId: input.clientId, status: { not: "CANCELLED" }, voucherDate: today } }),
    prisma.moneyEntry.findMany({ where: { clientId: input.clientId, entryDate: today } }),
    computeCashAndBankBalances(input.clientId),
    prisma.voucherDraft.findMany({ where: { clientId: input.clientId, status: { not: "CANCELLED" } }, select: { kind: true, partyLedger: true, amount: true, voucherDate: true } }),
  ]);
  let sales = 0;
  let receipts = 0;
  let payments = 0;
  for (const v of dayVouchers) {
    const a = Number(v.amount || 0);
    if (v.kind === "SALES") sales += a;
    else if (v.kind === "RECEIPT") receipts += a;
    else if (v.kind === "PAYMENT") payments += a;
  }
  for (const m of dayMoney) {
    const a = Number(m.amount || 0);
    if (m.type === "INCOME") receipts += a;
    else payments += a;
  }
  const byParty = new Map<string, { net: number; oldest: string }>();
  for (const v of allVouchers) {
    if (!v.partyLedger || v.kind === "CONTRA" || v.kind === "JOURNAL") continue;
    const cur = byParty.get(v.partyLedger) ?? { net: 0, oldest: v.voucherDate };
    const a = Number(v.amount || 0);
    if (v.kind === "SALES" || v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE") cur.net += a;
    else if (v.kind === "PURCHASE" || v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") cur.net -= a;
    if (v.voucherDate < cur.oldest) cur.oldest = v.voucherDate;
    byParty.set(v.partyLedger, cur);
  }
  let overdueCount = 0;
  let overdueTotal = 0;
  for (const info of byParty.values()) {
    if (info.net > 0.005 && daysBetween(info.oldest, today) > 30) {
      overdueCount += 1;
      overdueTotal += info.net;
    }
  }
  return [
    "Daily Summary (" + today + ")",
    "Aaj ki Sales: " + inr(sales),
    "Aaj ki Receipts: " + inr(receipts),
    "Aaj ke Payments: " + inr(payments),
    "Closing Cash: " + inr(cash) + " | Bank: " + inr(bank),
    overdueCount > 0 ? "Overdue (30+ din): " + overdueCount + " parties (" + inr(overdueTotal) + ")" : "Overdue (30+ din): Koi nahi",
    "",
    trustFooter(now),
  ].join("\n");
}

/** Generates a payment reminder draft for a party or top overdue parties. */
export async function buildPaymentReminderText(clientId: string, businessName: string, partyQuery?: string | null): Promise<string> {
  const vouchers = await prisma.voucherDraft.findMany({
    where: {
      clientId,
      status: { not: "CANCELLED" },
      ...(partyQuery ? { partyLedger: { contains: partyQuery.trim(), mode: "insensitive" } } : {}),
    },
    select: { kind: true, partyLedger: true, amount: true, voucherDate: true, voucherNumber: true },
  });

  const byParty = new Map<string, number>();
  for (const v of vouchers) {
    if (!v.partyLedger || v.kind === "CONTRA" || v.kind === "JOURNAL") continue;
    const cur = byParty.get(v.partyLedger) ?? 0;
    const a = Number(v.amount || 0);
    if (v.kind === "SALES" || v.kind === "PAYMENT" || v.kind === "DEBIT_NOTE") byParty.set(v.partyLedger, cur + a);
    else if (v.kind === "PURCHASE" || v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") byParty.set(v.partyLedger, cur - a);
  }

  const due = Array.from(byParty.entries())
    .map(([party, amount]) => ({ party, amount: round2(amount) }))
    .filter((r) => r.amount > 0.005)
    .sort((a, b) => b.amount - a.amount);

  if (!due.length) {
    return partyQuery
      ? partyQuery + " ka koi pending payment nahi dikh raha."
      : "Abhi kisi bhi party ka pending payment nahi hai.";
  }

  const target = due[0];
  const { pendingBills } = await getPartyPendingBills(clientId, target.party, "SALES");
  const billNote = pendingBills.length ? " (Bills: " + pendingBills.slice(0, 3).map((b) => b.voucherNumber).join(", ") + ")" : "";
  const sampleMsg =
    "Namaste " +
    target.party +
    ", " +
    businessName +
    " ki taraf se gentle payment reminder hai. Aapka " +
    inr(target.amount) +
    " baki hai" +
    billNote +
    ". Kripya jald payment kar dein. Dhanyavaad!";

  return [
    "Payment Reminder Ready (" + target.party + " — " + inr(target.amount) + ")",
    "",
    "Message draft:",
    sampleMsg,
    "",
    "(Note: Customer ko unke number par automated WhatsApp reminder bhejne ke liye Meta-approved WhatsApp template aur customer opt-in chahiye hota hai. Aap upar wala message seedha forward kar sakte hain.)",
  ].join("\n");
}

export { allocateBillsFifo };
