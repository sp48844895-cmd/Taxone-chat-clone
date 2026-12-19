import { formatInrFromPaise, toPaise } from "./engine";

/** Draft TTL: 30 minutes so an old draft is never accidentally committed hours later. */
export const DRAFT_TTL_MS = 30 * 60 * 1000;

export function isDraftExpired(expiresAt: Date | string, now: Date = new Date()): boolean {
  const exp = typeof expiresAt === "string" ? new Date(expiresAt) : expiresAt;
  return exp.getTime() <= now.getTime();
}

export function normalizePartyKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Pure write-guard check for global/workspace Kill Switch and CA Period Lock.
 * Reads and reports stay active even when writes are paused.
 */
export function evaluateWriteGuard(input: {
  globalWritesPaused: boolean;
  workspaceWritesPaused: boolean;
  periodLockedBefore?: string | null;
  voucherDate?: string | null;
}): { allowed: boolean; reason?: string; code?: "KILL_SWITCH" | "PERIOD_LOCKED" } {
  if (input.globalWritesPaused || input.workspaceWritesPaused) {
    return {
      allowed: false,
      code: "KILL_SWITCH",
      reason: "Entry save abhi temporarily paused hai (Admin Write Kill Switch ON). Reports aur balance check chalu hain — kuch nahi badla.",
    };
  }
  const lockDate = (input.periodLockedBefore ?? "").trim();
  const vDate = (input.voucherDate ?? "").trim();
  if (lockDate && vDate && /^\d{4}-\d{2}-\d{2}$/.test(lockDate) && /^\d{4}-\d{2}-\d{2}$/.test(vDate) && vDate <= lockDate) {
    return {
      allowed: false,
      code: "PERIOD_LOCKED",
      reason: lockDate + " tak ka period CA ne lock kar diya hai. " + vDate + " ki entry save nahi hui, kuch nahi badla.",
    };
  }
  return { allowed: true };
}

/** Pure wamid deduplication helper (used with DB unique constraint in production). */
export function createMemoryWamidDeduper() {
  const seen = new Set<string>();
  return {
    claim(wamid: string | null | undefined): boolean {
      const id = (wamid ?? "").trim();
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    },
    size(): number {
      return seen.size;
    },
  };
}

function daysBetween(olderYmd: string, newerYmd: string): number {
  const a = Date.parse(olderYmd + "T00:00:00Z");
  const b = Date.parse(newerYmd + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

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
