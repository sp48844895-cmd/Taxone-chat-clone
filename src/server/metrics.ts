import "server-only";

import { prisma } from "@/lib/db";
import { formatInrFromPaise, istDateString, toPaise } from "@/lib/accounting/engine";

export type FixedMetricName =
  | "sales_by_party"
  | "top_items"
  | "outstanding_ageing"
  | "cash_flow_forecast"
  | "books_health_check"
  | "item_margin_summary";

export type FixedMetricResult = {
  metric: FixedMetricName;
  period: string;
  asOfIst: string;
  summaryText: string;
  data: Record<string, unknown>;
};

function istTimestamp(now: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(now) + " IST";
}

function daysAgoIst(days: number, now: Date): string {
  return istDateString(new Date(now.getTime() - Math.max(1, days) * 86_400_000));
}

function daysBetween(olderYmd: string, newerYmd: string): number {
  const a = Date.parse(olderYmd + "T00:00:00Z");
  const b = Date.parse(newerYmd + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

/**
 * Pure computation helpers exported for deterministic unit tests (zero raw SQL).
 */
export function computeOutstandingAgeing(
  vouchers: Array<{ kind: string; partyLedger: string; amount: string; voucherDate: string }>,
  asOfYmd: string,
): {
  buckets: { d0_30Paise: number; d31_60Paise: number; d61_90Paise: number; d90PlusPaise: number };
  totalReceivablePaise: number;
  overdueParties: Array<{ party: string; netPaise: number; oldestDays: number }>;
} {
  const partyNet = new Map<string, { netPaise: number; oldestSaleDate: string }>();
  for (const v of vouchers) {
    const p = v.partyLedger.trim();
    if (!p || /^cash$/i.test(p)) continue;
    const amt = toPaise(v.amount);
    const cur = partyNet.get(p) ?? { netPaise: 0, oldestSaleDate: v.voucherDate };
    if (v.kind === "SALES" || v.kind === "DEBIT_NOTE") {
      cur.netPaise += amt;
      if (v.voucherDate < cur.oldestSaleDate) cur.oldestSaleDate = v.voucherDate;
    } else if (v.kind === "RECEIPT" || v.kind === "CREDIT_NOTE") {
      cur.netPaise -= amt;
    }
    partyNet.set(p, cur);
  }

  const buckets = { d0_30Paise: 0, d31_60Paise: 0, d61_90Paise: 0, d90PlusPaise: 0 };
  let totalReceivablePaise = 0;
  const overdueParties: Array<{ party: string; netPaise: number; oldestDays: number }> = [];

  for (const [party, info] of partyNet.entries()) {
    if (info.netPaise <= 0) continue;
    totalReceivablePaise += info.netPaise;
    const age = daysBetween(info.oldestSaleDate, asOfYmd);
    if (age <= 30) buckets.d0_30Paise += info.netPaise;
    else if (age <= 60) buckets.d31_60Paise += info.netPaise;
    else if (age <= 90) buckets.d61_90Paise += info.netPaise;
    else buckets.d90PlusPaise += info.netPaise;
    if (age > 30) overdueParties.push({ party, netPaise: info.netPaise, oldestDays: age });
  }
  overdueParties.sort((a, b) => b.netPaise - a.netPaise);
  return { buckets, totalReceivablePaise, overdueParties };
}

export function computeBooksHealth(input: {
  cashBalancePaise: number;
  vouchers: Array<{ kind: string; partyLedger: string; amount: string; voucherDate: string; gstin: string }>;
  negativeStockItems: Array<{ name: string; qty: number; unit: string }>;
}): { issues: string[]; healthy: boolean } {
  const issues: string[] = [];
  if (input.cashBalancePaise < 0) {
    issues.push("Cash balance negative hai (" + formatInrFromPaise(input.cashBalancePaise) + ") — koi cash receipt chhoot gayi ho sakti hai.");
  }
  const seen = new Set<string>();
  let dupCount = 0;
  for (const v of input.vouchers) {
    const key = [v.kind, v.partyLedger.trim().toLowerCase(), toPaise(v.amount), v.voucherDate].join("|");
    if (seen.has(key)) dupCount += 1;
    else seen.add(key);
  }
  if (dupCount > 0) {
    issues.push(dupCount + " possible duplicate entries mili (same party, amount aur date).");
  }
  for (const item of input.negativeStockItems.slice(0, 5)) {
    issues.push("Negative stock: " + item.name + " (" + item.qty + " " + item.unit + ").");
  }
  return { issues, healthy: issues.length === 0 };
}

/**
 * Tenant-scoped fixed business metrics (NEVER executes AI-generated SQL).
 * Every query strictly filters by workspaceId AND clientId.
 */
export async function runFixedBusinessMetric(input: {
  workspaceId: string;
  clientId: string;
  metric: FixedMetricName;
  periodDays?: number;
  partyQuery?: string | null;
  now?: Date;
}): Promise<FixedMetricResult> {
  const now = input.now ?? new Date();
  const days = Math.min(365, Math.max(1, Math.round(input.periodDays ?? 30)));
  const fromDate = daysAgoIst(days, now);
  const toDate = istDateString(now);
  const period = fromDate + " se " + toDate;
  const asOfIst = istTimestamp(now);

  if (input.metric === "sales_by_party") {
    const rows = await prisma.voucherDraft.findMany({
      where: {
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        kind: "SALES",
        status: { not: "CANCELLED" },
        voucherDate: { gte: fromDate, lte: toDate },
        ...(input.partyQuery ? { partyLedger: { contains: input.partyQuery.trim(), mode: "insensitive" } } : {}),
      },
      select: { partyLedger: true, amount: true },
    });
    const byParty = new Map<string, number>();
    for (const r of rows) {
      byParty.set(r.partyLedger, (byParty.get(r.partyLedger) ?? 0) + toPaise(r.amount));
    }
    const ranked = [...byParty.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const totalPaise = ranked.reduce((s, [, p]) => s + p, 0);
    const lines = ranked.length
      ? ranked.map(([p, amt], i) => (i + 1) + ". " + p + ": " + formatInrFromPaise(amt)).join("\n")
      : "Is period me koi sales entry nahi mili.";
    return {
      metric: input.metric,
      period,
      asOfIst,
      data: { totalPaise, parties: ranked.map(([party, amountPaise]) => ({ party, amountPaise })) },
      summaryText:
        "Sales by Party (" + period + ")\nTotal: " + formatInrFromPaise(totalPaise) + "\n" + lines + "\n(Data as of " + asOfIst + ")",
    };
  }

  if (input.metric === "top_items") {
    const moves = await prisma.stockMovement.findMany({
      where: {
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        type: "OUT",
        createdAt: { gte: new Date(now.getTime() - days * 86_400_000) },
      },
      include: { item: { select: { name: true, unit: true, salePrice: true } } },
    });
    const map = new Map<string, { qty: number; unit: string; valuePaise: number }>();
    for (const m of moves) {
      const qty = Math.abs(Number(m.qty));
      const ratePaise = toPaise(Number(m.rate) || Number(m.item.salePrice) || 0);
      const cur = map.get(m.item.name) ?? { qty: 0, unit: m.item.unit, valuePaise: 0 };
      cur.qty += qty;
      cur.valuePaise += Math.round(qty * ratePaise);
      map.set(m.item.name, cur);
    }
    const ranked = [...map.entries()].sort((a, b) => b[1].valuePaise - a[1].valuePaise).slice(0, 8);
    const lines = ranked.length
      ? ranked.map(([name, d], i) => (i + 1) + ". " + name + ": " + d.qty + " " + d.unit + " (" + formatInrFromPaise(d.valuePaise) + ")").join("\n")
      : "Is period me koi stock movement nahi mila.";
    return {
      metric: input.metric,
      period,
      asOfIst,
      data: { items: ranked.map(([name, d]) => ({ name, ...d })) },
      summaryText: "Top Selling Items (" + period + ")\n" + lines + "\n(Data as of " + asOfIst + ")",
    };
  }

  if (input.metric === "outstanding_ageing") {
    const rows = await prisma.voucherDraft.findMany({
      where: {
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        kind: { in: ["SALES", "RECEIPT", "CREDIT_NOTE", "DEBIT_NOTE"] },
        status: { not: "CANCELLED" },
      },
      select: { kind: true, partyLedger: true, amount: true, voucherDate: true },
    });
    const ageing = computeOutstandingAgeing(rows, toDate);
    const topOverdue = ageing.overdueParties
      .slice(0, 5)
      .map((p) => "• " + p.party + ": " + formatInrFromPaise(p.netPaise) + " (" + p.oldestDays + " din)")
      .join("\n");
    return {
      metric: input.metric,
      period: "All open bills up to " + toDate,
      asOfIst,
      data: ageing,
      summaryText:
        "Outstanding Ageing (Total Lena: " + formatInrFromPaise(ageing.totalReceivablePaise) + ")\n" +
        "• 0-30 din: " + formatInrFromPaise(ageing.buckets.d0_30Paise) + "\n" +
        "• 31-60 din: " + formatInrFromPaise(ageing.buckets.d31_60Paise) + "\n" +
        "• 61-90 din: " + formatInrFromPaise(ageing.buckets.d61_90Paise) + "\n" +
        "• 90+ din: " + formatInrFromPaise(ageing.buckets.d90PlusPaise) +
        (topOverdue ? "\nOverdue parties:\n" + topOverdue : "") +
        "\n(Data as of " + asOfIst + ")",
    };
  }

  if (input.metric === "cash_flow_forecast") {
    const rows = await prisma.voucherDraft.findMany({
      where: {
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        kind: { in: ["RECEIPT", "PAYMENT", "SALES", "PURCHASE"] },
        status: { not: "CANCELLED" },
        voucherDate: { gte: fromDate, lte: toDate },
      },
      select: { kind: true, amount: true, accountLedger: true, ledgerEntries: true },
    });
    let inflowPaise = 0;
    let outflowPaise = 0;
    // Golden rules: only money that actually came in or went out counts. A credit sale / credit purchase
    // creates a receivable / payable, not cash; cash moves on receipts, payments and cash/bank bills.
    const cashBank = /cash|bank|hdfc|sbi|icici|axis|kotak|upi/i;
    for (const r of rows) {
      if (Array.isArray(r.ledgerEntries) && r.ledgerEntries.length > 0) {
        for (const raw of r.ledgerEntries as Array<{ ledger?: string; side?: string; amount?: number }>) {
          if (!cashBank.test(String(raw.ledger ?? ""))) continue;
          const val = toPaise(Number(raw.amount ?? 0));
          if (raw.side === "DR") inflowPaise += val;
          else outflowPaise += val;
        }
        continue;
      }
      const amt = toPaise(r.amount);
      if (r.kind === "RECEIPT") inflowPaise += amt;
      else if (r.kind === "PAYMENT") outflowPaise += amt;
      else if ((r.kind === "SALES" || r.kind === "PURCHASE") && /^(cash|bank)$/i.test((r.accountLedger || "").trim())) {
        if (r.kind === "SALES") inflowPaise += amt;
        else outflowPaise += amt;
      }
    }
    const dailyNetPaise = Math.round((inflowPaise - outflowPaise) / days);
    const forecast15Paise = dailyNetPaise * 15;
    return {
      metric: input.metric,
      period,
      asOfIst,
      data: { inflowPaise, outflowPaise, dailyNetPaise, forecast15Paise },
      summaryText:
        "15-Day Cash Flow Estimate (pichhle " + days + " din ke base par)\n" +
        "• Inflow: " + formatInrFromPaise(inflowPaise) + " | Outflow: " + formatInrFromPaise(outflowPaise) + "\n" +
        "• Estimated 15-day net flow: " + (forecast15Paise >= 0 ? "+" : "") + formatInrFromPaise(forecast15Paise) +
        "\n(Data as of " + asOfIst + ")",
    };
  }

  if (input.metric === "item_margin_summary") {
    const items = await prisma.stockItem.findMany({
      where: { workspaceId: input.workspaceId, clientId: input.clientId },
      select: { name: true, unit: true, purchasePrice: true, salePrice: true },
      take: 25,
    });
    const rows = items
      .map((i) => {
        const buy = toPaise(Number(i.purchasePrice));
        const sell = toPaise(Number(i.salePrice));
        const marginPaise = sell - buy;
        const marginPct = sell > 0 ? Math.round((marginPaise / sell) * 1000) / 10 : 0;
        return { name: i.name, unit: i.unit, buyPaise: buy, sellPaise: sell, marginPaise, marginPct };
      })
      .filter((r) => r.sellPaise > 0)
      .sort((a, b) => b.marginPct - a.marginPct)
      .slice(0, 8);
    const lines = rows.length
      ? rows.map((r) => "• " + r.name + ": Sell " + formatInrFromPaise(r.sellPaise) + " vs Buy " + formatInrFromPaise(r.buyPaise) + " (" + r.marginPct + "% margin)").join("\n")
      : "Item master me purchase aur sale price set nahi hai.";
    return {
      metric: input.metric,
      period: "Current item master",
      asOfIst,
      data: { items: rows },
      summaryText: "Item Margin Summary\n" + lines + "\n(Data as of " + asOfIst + ")",
    };
  }

  // books_health_check
  const vouchers = await prisma.voucherDraft.findMany({
    where: {
      workspaceId: input.workspaceId,
      clientId: input.clientId,
      status: { not: "CANCELLED" },
      voucherDate: { gte: fromDate, lte: toDate },
    },
    select: { kind: true, partyLedger: true, accountLedger: true, amount: true, voucherDate: true, gstin: true },
  });
  let cashBalancePaise = 0;
  for (const v of vouchers) {
    if (!/^cash$/i.test(v.accountLedger.trim())) continue;
    const amt = toPaise(v.amount);
    if (v.kind === "RECEIPT" || v.kind === "SALES") cashBalancePaise += amt;
    else if (v.kind === "PAYMENT" || v.kind === "PURCHASE") cashBalancePaise -= amt;
  }
  const health = computeBooksHealth({ cashBalancePaise, vouchers, negativeStockItems: [] });
  return {
    metric: "books_health_check",
    period,
    asOfIst,
    data: health,
    summaryText:
      "Munim Health Check (" + period + ")\n" +
      (health.healthy
        ? "✅ Books saaf hain — koi negative cash, duplicate ya bada issue nahi mila."
        : health.issues.map((i) => "⚠️ " + i).join("\n")) +
      "\n(Data as of " + asOfIst + ")",
  };
}
