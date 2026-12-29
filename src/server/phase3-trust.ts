import "server-only";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { buildReversalEntries, type DoubleEntryLine } from "@/lib/accounting/engine";
import { deriveLines } from "@/lib/ledger/derive";

/** Either the normal client or a transaction client, so callers can compose larger atomic writes. */
export type PrismaLike = Prisma.TransactionClient;

/** Draft TTL: 30 minutes so an old draft is never accidentally committed hours later. */
export const DRAFT_TTL_MS = 30 * 60 * 1000;

export function isDraftExpired(expiresAt: Date | string, now: Date = new Date()): boolean {
  const exp = typeof expiresAt === "string" ? new Date(expiresAt) : expiresAt;
  return exp.getTime() <= now.getTime();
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

export async function checkWorkspaceWriteGuard(workspaceId: string, voucherDate?: string): Promise<{ allowed: boolean; reason?: string; code?: "KILL_SWITCH" | "PERIOD_LOCKED" }> {
  const globalPaused = /^(1|true|yes|on)$/i.test((process.env.TAXONE_WRITES_PAUSED ?? "").trim());
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { writesPaused: true, periodLockedBefore: true },
  });
  return evaluateWriteGuard({
    globalWritesPaused: globalPaused,
    workspaceWritesPaused: Boolean(ws?.writesPaused),
    periodLockedBefore: ws?.periodLockedBefore ?? "",
    voucherDate,
  });
}

/**
 * Webhook wamid deduplication using ProcessedWhatsAppMessage(@unique wamid).
 * Returns true if this wamid is NEW and claimed; false if it is a duplicate retry.
 */
export async function claimWhatsAppMessageId(wamid: string | null | undefined, workspaceId?: string | null): Promise<boolean> {
  const id = (wamid ?? "").trim();
  if (!id) return true;
  try {
    await prisma.processedWhatsAppMessage.create({
      data: { wamid: id, workspaceId: workspaceId ?? null },
    });
    return true;
  } catch (err) {
    const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "";
    if (code === "P2002") {
      return false;
    }
    throw err;
  }
}

/**
 * Gives a claimed message id back. Used when a message was claimed but could
 * not even be queued, so that WhatsApp's redelivery of it is processed
 * instead of being dropped as a duplicate.
 */
export async function releaseWhatsAppMessageId(wamid: string | null | undefined): Promise<void> {
  const id = (wamid ?? "").trim();
  if (!id) return;
  await prisma.processedWhatsAppMessage.deleteMany({ where: { wamid: id } }).catch(() => undefined);
}

export type PartyDefaultRecord = {
  partyName: string;
  defaultMode: "cash" | "bank" | "credit" | "";
  defaultBank: string;
  lastItemRates: Record<string, { rate: number; unit: string; updatedAt: string }>;
};

export function normalizePartyKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function loadPartyDefault(clientId: string, partyName: string): Promise<PartyDefaultRecord | null> {
  const key = normalizePartyKey(partyName);
  if (!key || key === "cash") return null;
  const row = await prisma.partyDefault.findUnique({
    where: { clientId_partyKey: { clientId, partyKey: key } },
  });
  if (!row) return null;
  const mode = row.defaultMode === "cash" || row.defaultMode === "bank" || row.defaultMode === "credit" ? row.defaultMode : "";
  const rates =
    row.lastItemRates && typeof row.lastItemRates === "object" && !Array.isArray(row.lastItemRates)
      ? (row.lastItemRates as Record<string, { rate: number; unit: string; updatedAt: string }>)
      : {};
  return {
    partyName: row.partyName,
    defaultMode: mode,
    defaultBank: row.defaultBank,
    lastItemRates: rates,
  };
}

export async function learnPartyDefault(input: {
  workspaceId: string;
  clientId: string;
  partyName: string;
  mode?: "cash" | "bank" | "credit" | "";
  bankName?: string;
  items?: Array<{ name: string; rate?: number | null; unit?: string | null }>;
}): Promise<void> {
  const key = normalizePartyKey(input.partyName);
  if (!key || key === "cash") return;
  const existing = await prisma.partyDefault.findUnique({
    where: { clientId_partyKey: { clientId: input.clientId, partyKey: key } },
  });
  const rates: Record<string, { rate: number; unit: string; updatedAt: string }> =
    existing?.lastItemRates && typeof existing.lastItemRates === "object" && !Array.isArray(existing.lastItemRates)
      ? { ...(existing.lastItemRates as Record<string, { rate: number; unit: string; updatedAt: string }>) }
      : {};
  const nowIso = new Date().toISOString();
  for (const item of input.items ?? []) {
    if (item.name && typeof item.rate === "number" && item.rate > 0) {
      rates[item.name.trim().toLowerCase()] = { rate: item.rate, unit: item.unit?.trim() || "pcs", updatedAt: nowIso };
    }
  }
  await prisma.partyDefault.upsert({
    where: { clientId_partyKey: { clientId: input.clientId, partyKey: key } },
    create: {
      workspaceId: input.workspaceId,
      clientId: input.clientId,
      partyKey: key,
      partyName: input.partyName.trim(),
      defaultMode: input.mode || "",
      defaultBank: input.bankName?.trim() || "",
      lastItemRates: rates,
      uses: 1,
    },
    update: {
      partyName: input.partyName.trim(),
      ...(input.mode ? { defaultMode: input.mode } : {}),
      ...(input.bankName?.trim() ? { defaultBank: input.bankName.trim() } : {}),
      lastItemRates: rates,
      uses: { increment: 1 },
    },
  });
}

export async function logMisparse(input: {
  workspaceId: string;
  clientId?: string | null;
  rawMessage: string;
  parsedIntent?: string;
  parsedDraft?: unknown;
  correctionReason: "user_cancel" | "user_skip" | "user_edit" | "draft_switch";
  correctionText?: string;
  waMessageId?: string | null;
}): Promise<void> {
  try {
    await prisma.misparseLog.create({
      data: {
        workspaceId: input.workspaceId,
        clientId: input.clientId ?? null,
        rawMessage: input.rawMessage.slice(0, 1000),
        parsedIntent: (input.parsedIntent ?? "").slice(0, 60),
        parsedDraft: input.parsedDraft !== undefined ? (input.parsedDraft as object) : undefined,
        correctionReason: input.correctionReason,
        correctionText: (input.correctionText ?? "").slice(0, 500),
        waMessageId: input.waMessageId ?? null,
      },
    });
  } catch {
    // Never break user flow if misparse logging fails.
  }
}

/**
 * Reversal-based undo: keeps the original committed voucher immutable for audit
 * and inserts a linked balanced reversal voucher (opposite DR/CR lines).
 */
export async function createReversalVoucher(input: {
  workspaceId: string;
  clientId: string;
  originalVoucherId: string;
  waMessageId?: string | null;
  reason?: string;
  source?: "WHATSAPP" | "MANUAL";
}, db: PrismaLike = prisma): Promise<{ reversalId: string; reversalNumber: string } | null> {
  const original = await db.voucherDraft.findFirst({
    where: { id: input.originalVoucherId, workspaceId: input.workspaceId, clientId: input.clientId },
  });
  if (!original) return null;

  // Reverse exactly the lines the ledger holds for this voucher. For a voucher
  // saved without lines (a register or bank import) those are worked out from
  // its header, tax included, so the reversal cancels every one of them.
  const settlements = await db.voucherDraft.count({ where: { billId: original.id, status: { not: "CANCELLED" } } });
  const posted = deriveLines(original, { hasSettlements: settlements > 0 });
  const toReverse: DoubleEntryLine[] = posted.ok
    ? posted.lines.map((item) => ({ ledger: item.ledger, side: item.side, amount: item.paise / 100, amountPaise: item.paise, group: item.group }))
    : [
        { ledger: original.accountLedger || "Cash", side: "DR", amount: Number(original.amount) || 0 },
        { ledger: original.partyLedger || "Party", side: "CR", amount: Number(original.amount) || 0 },
      ];
  const reversal = buildReversalEntries(toReverse);

  const reversalNumber = "REV-" + original.voucherNumber;
  const created = await db.voucherDraft.create({
    data: {
      workspaceId: input.workspaceId,
      clientId: input.clientId,
      kind: "JOURNAL",
      voucherDate: original.voucherDate,
      voucherNumber: reversalNumber,
      partyLedger: original.partyLedger,
      accountLedger: original.accountLedger,
      amount: reversal.totalDebit.toFixed(2),
      taxable: reversal.totalDebit.toFixed(2),
      narration: (input.reason || "Reversal of " + original.voucherNumber).slice(0, 240),
      source: input.source ?? "WHATSAPP",
      status: "PUSHED",
      waMessageId: input.waMessageId ?? null,
      reversesId: original.id,
      ledgerEntries: reversal.entries,
      lines: {
        create: reversal.entries.map((e) => ({
          description: e.side + " " + e.ledger,
          amount: e.amount.toFixed(2),
        })),
      },
    },
  });

  await db.voucherDraft.update({
    where: { id: original.id },
    data: { status: "CANCELLED" },
  });

  return { reversalId: created.id, reversalNumber };
}
