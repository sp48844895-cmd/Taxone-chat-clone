import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { groupFor, nameKey, STANDARD_GROUPS, standardGroup } from "@/lib/ledger/chart";
import { deriveLines, deriveMoneyLines, type Derived, type PostingLine } from "@/lib/ledger/derive";

type Tx = Prisma.TransactionClient;

/**
 * Keeps EntryLine in step with vouchers and cash-book entries.
 *
 * Many parts of the app create and change vouchers. Rather than trust every
 * one of them to also write ledger lines, each voucher carries a marker
 * (ledgerSyncedAt) that equals its updatedAt only while its lines are
 * current. Any change to the voucher moves updatedAt and so makes it stale;
 * ensureLedgerCurrent rebuilds the lines of stale vouchers before a report
 * reads them. A write path that forgets the ledger therefore cannot produce
 * a wrong report, only a slightly slower one.
 */

/** Creates the standard groups for a client's books if they are missing. */
export async function ensureChart(db: Tx, clientId: string): Promise<Map<string, string>> {
  const existing = await db.accountGroup.findMany({ where: { clientId }, select: { id: true, nameKey: true } });
  const ids = new Map(existing.map((group) => [group.nameKey, group.id]));
  for (const group of STANDARD_GROUPS) {
    const key = nameKey(group.name);
    if (ids.has(key)) continue;
    const parentId = group.parent ? ids.get(nameKey(group.parent)) ?? null : null;
    const created = await db.accountGroup.upsert({
      where: { clientId_nameKey: { clientId, nameKey: key } },
      update: {},
      create: { clientId, name: group.name, nameKey: key, nature: group.nature, parentId, isSystem: true },
      select: { id: true },
    });
    ids.set(key, created.id);
  }
  return ids;
}

async function accountIdFor(db: Tx, clientId: string, groups: Map<string, string>, line: PostingLine, cache: Map<string, string>): Promise<string> {
  const key = nameKey(line.ledger);
  const cached = cache.get(key);
  if (cached) return cached;
  const found = await db.account.findUnique({ where: { clientId_nameKey: { clientId, nameKey: key } }, select: { id: true } });
  if (found) {
    cache.set(key, found.id);
    return found.id;
  }
  const groupName = groupFor(line.ledger, line.side, line.group);
  const groupId = groups.get(nameKey(groupName)) ?? groups.get(nameKey(standardGroup("Suspense A/c")!.name))!;
  const party = await db.party.findFirst({ where: { clientId, name: { equals: line.ledger.trim(), mode: "insensitive" } }, select: { id: true } });
  const created = await db.account.upsert({
    where: { clientId_nameKey: { clientId, nameKey: key } },
    update: {},
    create: { clientId, groupId, name: line.ledger.trim().replace(/\s+/g, " "), nameKey: key, partyId: party?.id ?? null },
    select: { id: true },
  });
  cache.set(key, created.id);
  return created.id;
}

async function writeLines(
  db: Tx,
  owner: { workspaceId: string; clientId: string; voucherId?: string; moneyEntryId?: string; entryDate: string },
  derived: Derived,
): Promise<string> {
  await db.entryLine.deleteMany({ where: owner.voucherId ? { voucherId: owner.voucherId } : { moneyEntryId: owner.moneyEntryId } });
  if (!derived.ok) return derived.reason;
  const groups = await ensureChart(db, owner.clientId);
  const cache = new Map<string, string>();
  const data = [];
  let lineNo = 0;
  for (const line of derived.lines) {
    data.push({
      workspaceId: owner.workspaceId,
      clientId: owner.clientId,
      voucherId: owner.voucherId ?? null,
      moneyEntryId: owner.moneyEntryId ?? null,
      accountId: await accountIdFor(db, owner.clientId, groups, line, cache),
      side: line.side,
      amountPaise: BigInt(line.paise),
      entryDate: owner.entryDate,
      lineNo: lineNo++,
    });
  }
  await db.entryLine.createMany({ data });
  return "";
}

/**
 * Rebuilds the entry lines of one voucher inside the caller's transaction.
 * A cancelled voucher keeps its lines only when a reversal voucher offsets
 * them; a voucher cancelled without one simply leaves the books.
 */
export async function syncVoucherLines(db: Tx, voucherId: string, options: { fromSettlement?: boolean } = {}): Promise<void> {
  // Lock the row so two rebuilds of the same voucher cannot interleave.
  await db.$queryRaw`SELECT id FROM "VoucherDraft" WHERE id = ${voucherId} FOR UPDATE`;
  const voucher = await db.voucherDraft.findUnique({ where: { id: voucherId } });
  if (!voucher) return;
  const live = { status: { not: "CANCELLED" as const } };
  const hasSettlements = (await db.voucherDraft.count({ where: { billId: voucher.id, ...live } })) > 0;
  let derived: Derived;
  if (voucher.status === "CANCELLED") {
    const reversed = await db.voucherDraft.count({ where: { reversesId: voucher.id } });
    derived = reversed > 0 ? deriveLines(voucher, { hasSettlements }) : { ok: false, reason: "" };
  } else {
    derived = deriveLines(voucher, { hasSettlements });
  }
  const issue = await writeLines(
    db,
    { workspaceId: voucher.workspaceId, clientId: voucher.clientId, voucherId: voucher.id, entryDate: voucher.voucherDate },
    derived,
  );
  // A failed statement would abort the whole transaction, so check first
  // rather than try and catch: the bill may have been deleted since.
  const bill = voucher.billId ? await db.voucherDraft.findUnique({ where: { id: voucher.billId }, select: { id: true } }) : null;
  if (bill && derived.ok) {
    const paise = derived.lines.filter((line) => line.side === "DR").reduce((total, line) => total + line.paise, 0);
    await db.billAllocation.upsert({
      where: { billId_settlementId: { billId: bill.id, settlementId: voucher.id } },
      update: { amountPaise: BigInt(paise) },
      create: { clientId: voucher.clientId, billId: bill.id, settlementId: voucher.id, amountPaise: BigInt(paise) },
    });
  } else {
    await db.billAllocation.deleteMany({ where: { settlementId: voucher.id } });
  }
  // Raw, so updatedAt is not moved by marking the voucher as synced.
  await db.$executeRaw`UPDATE "VoucherDraft" SET "ledgerSyncedAt" = "updatedAt", "ledgerIssue" = ${issue} WHERE id = ${voucherId}`;
  // A settlement changes how its bill is posted (see deriveLines), so the bill follows.
  if (bill && !options.fromSettlement) {
    await syncVoucherLines(db, bill.id, { fromSettlement: true });
  }
}

export async function syncMoneyEntryLines(db: Tx, moneyEntryId: string): Promise<void> {
  await db.$queryRaw`SELECT id FROM "MoneyEntry" WHERE id = ${moneyEntryId} FOR UPDATE`;
  const entry = await db.moneyEntry.findUnique({ where: { id: moneyEntryId } });
  if (!entry) return;
  const issue = await writeLines(
    db,
    { workspaceId: entry.workspaceId, clientId: entry.clientId, moneyEntryId: entry.id, entryDate: entry.entryDate },
    deriveMoneyLines(entry),
  );
  await db.$executeRaw`UPDATE "MoneyEntry" SET "ledgerSyncedAt" = "updatedAt", "ledgerIssue" = ${issue} WHERE id = ${moneyEntryId}`;
}

export type LedgerSyncResult = { vouchers: number; moneyEntries: number };

/**
 * Brings a client's ledger up to date: rebuilds lines for every voucher and
 * cash-book entry changed since its lines were last written. Call before
 * reading balances. Pass `all` to rebuild everything (the one-time backfill).
 */
export async function ensureLedgerCurrent(clientId: string, options: { all?: boolean } = {}): Promise<LedgerSyncResult> {
  const staleVouchers = options.all
    ? await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "VoucherDraft" WHERE "clientId" = ${clientId} ORDER BY "createdAt"`
    : await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "VoucherDraft"
        WHERE "clientId" = ${clientId} AND ("ledgerSyncedAt" IS NULL OR "ledgerSyncedAt" <> "updatedAt")
        ORDER BY "createdAt"`;
  const staleMoney = options.all
    ? await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "MoneyEntry" WHERE "clientId" = ${clientId} ORDER BY "createdAt"`
    : await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "MoneyEntry"
        WHERE "clientId" = ${clientId} AND ("ledgerSyncedAt" IS NULL OR "ledgerSyncedAt" <> "updatedAt")
        ORDER BY "createdAt"`;
  if (staleVouchers.length === 0 && staleMoney.length === 0) return { vouchers: 0, moneyEntries: 0 };
  await prisma.$transaction((tx) => ensureChart(tx, clientId));
  for (const row of staleVouchers) {
    await prisma.$transaction((tx) => syncVoucherLines(tx, row.id), { timeout: 20000 });
  }
  for (const row of staleMoney) {
    await prisma.$transaction((tx) => syncMoneyEntryLines(tx, row.id), { timeout: 20000 });
  }
  // A voucher cancelled by an undo keeps its lines only because its reversal
  // exists; the reversal is written first, so revisit originals it points at.
  const reversedOriginals = await prisma.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM "VoucherDraft" o
    WHERE o."clientId" = ${clientId} AND o.status = 'CANCELLED'
      AND EXISTS (SELECT 1 FROM "VoucherDraft" r WHERE r."reversesId" = o.id)
      AND NOT EXISTS (SELECT 1 FROM "EntryLine" e WHERE e."voucherId" = o.id)
      AND o."ledgerIssue" = ''`;
  for (const row of reversedOriginals) {
    await prisma.$transaction((tx) => syncVoucherLines(tx, row.id), { timeout: 20000 });
  }
  return { vouchers: staleVouchers.length, moneyEntries: staleMoney.length };
}

/** Hands out the next number in a voucher series, safely under concurrent saves. */
export async function nextVoucherNumber(db: Tx, clientId: string, kind: Prisma.VoucherSeriesCreateInput["kind"], prefix: string, pad = 4): Promise<string> {
  const existing = await db.voucherSeries.findUnique({ where: { clientId_kind_fyLabel: { clientId, kind, fyLabel: "ALL" } } });
  if (!existing) {
    // Start after the highest number already used with this prefix, so a new
    // series never repeats a number issued before the series existed.
    const used = await db.voucherDraft.findMany({ where: { clientId, voucherNumber: { startsWith: prefix } }, select: { voucherNumber: true } });
    let highest = 0;
    for (const row of used) {
      const match = row.voucherNumber.slice(prefix.length).match(/^(\d+)$/);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    // skipDuplicates: a concurrent save may have created the series first.
    await db.voucherSeries.createMany({ data: [{ clientId, kind, fyLabel: "ALL", prefix, nextNumber: highest + 1 }], skipDuplicates: true });
  }
  const rows = await db.$queryRaw<{ issued: number }[]>`
    UPDATE "VoucherSeries" SET "nextNumber" = "nextNumber" + 1, "updatedAt" = now()
    WHERE "clientId" = ${clientId} AND kind = ${kind}::"VoucherKind" AND "fyLabel" = 'ALL'
    RETURNING "nextNumber" - 1 AS issued`;
  const issued = Number(rows[0]?.issued ?? 1);
  return prefix + String(issued).padStart(pad, "0");
}

/**
 * Issues a voucher number in its own short transaction. If the save that
 * follows fails the number is skipped, which is harmless; reusing a number
 * is not.
 */
export async function issueVoucherNumber(clientId: string, kind: Prisma.VoucherSeriesCreateInput["kind"], prefix: string): Promise<string> {
  return prisma.$transaction((tx) => nextVoucherNumber(tx, clientId, kind, prefix));
}

/**
 * Renames a party everywhere the ledger knows it: on vouchers, in the lines
 * saved with them, and on the ledger account itself. Without the middle step
 * the saved lines would keep posting to the old name.
 */
export async function renamePartyLedger(db: Tx, clientId: string, oldName: string, newName: string): Promise<void> {
  const oldKey = nameKey(oldName);
  const newKey = nameKey(newName);
  if (oldKey === newKey && oldName.trim() === newName.trim()) return;
  const vouchers = await db.voucherDraft.findMany({
    where: { clientId, partyLedger: { equals: oldName, mode: "insensitive" } },
    select: { id: true, ledgerEntries: true },
  });
  for (const voucher of vouchers) {
    const entries = Array.isArray(voucher.ledgerEntries)
      ? (voucher.ledgerEntries as Prisma.JsonArray).map((item) =>
          item && typeof item === "object" && !Array.isArray(item) && nameKey(String(item.ledger ?? "")) === oldKey ? { ...item, ledger: newName } : item,
        )
      : undefined;
    await db.voucherDraft.update({ where: { id: voucher.id }, data: { partyLedger: newName, ...(entries ? { ledgerEntries: entries as Prisma.InputJsonValue } : {}) } });
  }
  const [oldAccount, newAccount] = await Promise.all([
    db.account.findUnique({ where: { clientId_nameKey: { clientId, nameKey: oldKey } } }),
    oldKey === newKey ? null : db.account.findUnique({ where: { clientId_nameKey: { clientId, nameKey: newKey } } }),
  ]);
  // When the new name already has an account the two are being merged: the
  // vouchers above are now stale, and re-posting moves their lines across.
  if (oldAccount && !newAccount) {
    await db.account.update({ where: { id: oldAccount.id }, data: { name: newName.trim().replace(/\s+/g, " "), nameKey: newKey } });
  }
}
