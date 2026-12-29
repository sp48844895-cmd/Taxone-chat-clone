import "server-only";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { categoryOf, type GroupRef } from "@/lib/tally/books";
import { tallyDate } from "@/lib/tally/mapping";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

const text = (max: number) => z.string().max(max).default("");
const amount = z.number().finite().default(0);

const companySchema = z.object({
  name: text(300),
  guid: text(200),
  booksFrom: text(20),
  startingFrom: text(20),
  state: text(200),
  pincode: text(40),
  email: text(300),
  phone: text(100),
  country: text(100),
  gstin: text(40),
  address: text(1000),
}).partial();

const groupSchema = z.object({ name: z.string().min(1).max(300), parent: text(300), guid: z.string().min(1).max(200), alterId: amount, isRevenue: z.boolean().default(false) });

const ledgerSchema = z.object({
  name: z.string().min(1).max(300),
  parent: text(300),
  guid: z.string().min(1).max(200),
  alterId: amount,
  openingBalance: amount,
  closingBalance: amount,
  gstin: text(40),
  state: text(200),
  pincode: text(40),
  address: text(1000),
  phone: text(100),
  email: text(300),
});

const stockSchema = z.object({
  name: z.string().min(1).max(300),
  parent: text(300),
  guid: z.string().min(1).max(200),
  alterId: amount,
  unit: text(60),
  openingQty: amount,
  openingValue: amount,
  closingQty: amount,
  closingRate: amount,
  closingValue: amount,
  hsn: text(40),
});

const voucherSchema = z.object({
  guid: z.string().min(1).max(200),
  masterId: text(40),
  alterId: amount,
  date: z.string().regex(/^\d{8}$/),
  type: text(200),
  baseType: text(200),
  number: text(200),
  party: text(300),
  narration: text(4000),
  amount,
  cancelled: z.boolean().default(false),
  optional: z.boolean().default(false),
  ledgerEntries: z.array(z.object({ ledger: z.string().max(300), amount, debit: z.boolean().default(false) })).max(500).default([]),
  inventoryEntries: z.array(z.object({ item: z.string().max(300), qty: amount, unit: text(60), rate: amount, amount, inward: z.boolean().default(false) })).max(500).default([]),
});

export const importSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("masters"),
    jobId: z.string().min(1),
    company: companySchema.default({}),
    balanceDate: text(20),
    groups: z.array(groupSchema).max(5000).default([]),
    voucherTypes: z.array(z.object({ name: z.string().max(300), parent: text(300), guid: text(200) })).max(2000).default([]),
    ledgers: z.array(ledgerSchema).max(50000).default([]),
    stockItems: z.array(stockSchema).max(50000).default([]),
  }),
  z.object({
    kind: z.literal("vouchers"),
    jobId: z.string().min(1),
    vouchers: z.array(voucherSchema).max(1000),
  }),
]);

export type ImportBody = z.infer<typeof importSchema>;

function jobCompany(payload: Prisma.JsonValue): string {
  if (payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.companyName === "string") {
    return payload.companyName;
  }
  return "";
}

function dec(value: number, places = 2): Prisma.Decimal {
  return new Prisma.Decimal(Number.isFinite(value) ? value.toFixed(places) : "0");
}

/** Stores one batch the connector read from Tally. Keyed by Tally GUID, so a second pull updates rows. */
export async function importTallyBatch(workspaceId: string, body: ImportBody) {
  const job = await prisma.tallyJob.findFirst({ where: { id: body.jobId, workspaceId } });
  if (!job || job.type !== "PULL_BOOKS") {
    throw new ChatError("Pull job not found.", 404);
  }
  if (job.status !== "CLAIMED") {
    throw new ChatError("This pull job is no longer running.", 409);
  }
  const companyName = jobCompany(job.payload);
  if (!companyName) {
    throw new ChatError("The pull job has no Tally company.", 400);
  }
  if (body.kind === "masters") {
    return importMasters(workspaceId, companyName, job.id, body);
  }
  return importVouchers(workspaceId, companyName, job.id, body.vouchers);
}

async function importMasters(workspaceId: string, companyName: string, jobId: string, body: Extract<ImportBody, { kind: "masters" }>) {
  const now = new Date();
  const groups: GroupRef[] = body.groups.map((group) => ({ name: group.name, parent: group.parent }));
  for (const group of body.groups) {
    await prisma.tallyGroup.upsert({
      where: { workspaceId_companyName_guid: { workspaceId, companyName, guid: group.guid } },
      create: { workspaceId, companyName, guid: group.guid, name: group.name, parent: group.parent, primaryGroup: categoryOf(group.name, groups), isRevenue: group.isRevenue, pullJobId: jobId },
      update: { name: group.name, parent: group.parent, primaryGroup: categoryOf(group.name, groups), isRevenue: group.isRevenue, pullJobId: jobId },
    });
  }

  const existing = await prisma.tallyLedger.findMany({ where: { workspaceId, companyName }, select: { id: true, name: true, guid: true } });
  const byGuid = new Map(existing.filter((row) => row.guid).map((row) => [row.guid as string, row]));
  const byName = new Map(existing.map((row) => [row.name.toLowerCase(), row]));
  for (const ledger of body.ledgers) {
    const data = {
      name: ledger.name,
      parent: ledger.parent,
      guid: ledger.guid,
      alterId: Math.trunc(ledger.alterId),
      primaryGroup: categoryOf(ledger.parent, groups),
      openingBalance: dec(ledger.openingBalance),
      closingBalance: dec(ledger.closingBalance),
      gstin: ledger.gstin,
      state: ledger.state,
      address: ledger.address,
      pincode: ledger.pincode,
      phone: ledger.phone,
      email: ledger.email,
      pullJobId: jobId,
      syncedAt: now,
    };
    const sameGuid = byGuid.get(ledger.guid);
    const sameName = byName.get(ledger.name.toLowerCase());
    if (sameGuid) {
      if (sameName && sameName.id !== sameGuid.id) {
        // Renamed in Tally onto a name another (stale) row still holds.
        await prisma.tallyLedger.delete({ where: { id: sameName.id } });
        byName.delete(ledger.name.toLowerCase());
      }
      await prisma.tallyLedger.update({ where: { id: sameGuid.id }, data });
    } else if (sameName && (!sameName.guid || !body.ledgers.some((other) => other.guid === sameName.guid))) {
      await prisma.tallyLedger.update({ where: { id: sameName.id }, data });
    } else {
      const created = await prisma.tallyLedger.create({ data: { workspaceId, companyName, ...data } });
      byName.set(ledger.name.toLowerCase(), { id: created.id, name: created.name, guid: created.guid });
    }
  }

  for (const item of body.stockItems) {
    const data = {
      name: item.name,
      parent: item.parent,
      unit: item.unit,
      hsn: item.hsn,
      alterId: Math.trunc(item.alterId),
      openingQty: dec(item.openingQty, 3),
      openingValue: dec(Math.abs(item.openingValue)),
      closingQty: dec(item.closingQty, 3),
      closingRate: dec(item.closingRate),
      closingValue: dec(Math.abs(item.closingValue)),
      pullJobId: jobId,
      syncedAt: now,
    };
    await prisma.tallyStockItem.upsert({
      where: { workspaceId_companyName_guid: { workspaceId, companyName, guid: item.guid } },
      create: { workspaceId, companyName, guid: item.guid, ...data },
      update: data,
    });
  }

  const company = body.company;
  await prisma.tallySync.upsert({
    where: { workspaceId_companyName: { workspaceId, companyName } },
    create: { workspaceId, companyName, companyInfo: company as Prisma.InputJsonValue, booksFrom: company.booksFrom ?? "", balanceDate: body.balanceDate },
    update: { companyInfo: company as Prisma.InputJsonValue, booksFrom: company.booksFrom ?? "", balanceDate: body.balanceDate },
  });
  return { groups: body.groups.length, ledgers: body.ledgers.length, stockItems: body.stockItems.length };
}

async function importVouchers(workspaceId: string, companyName: string, jobId: string, vouchers: z.infer<typeof voucherSchema>[]) {
  // Vouchers Taxone pushed come back in the pull: mark them so nobody posts them again.
  const links = await prisma.tallyLink.findMany({ where: { workspaceId, companyName }, select: { clientId: true } });
  const numbers = [...new Set(vouchers.map((voucher) => voucher.number).filter(Boolean))];
  const masterIds = [...new Set(vouchers.map((voucher) => voucher.masterId).filter(Boolean))];
  const pushed = links.length
    ? await prisma.voucherDraft.findMany({
        where: {
          workspaceId,
          clientId: { in: links.map((link) => link.clientId) },
          status: "PUSHED",
          OR: [{ voucherNumber: { in: numbers } }, { tallyVoucherId: { in: masterIds } }],
        },
        select: { id: true, voucherNumber: true, voucherDate: true, tallyVoucherId: true },
      })
    : [];
  const now = new Date();
  for (const voucher of vouchers) {
    const draft = pushed.find((row) => (voucher.masterId && row.tallyVoucherId === voucher.masterId)
      || (row.voucherNumber === voucher.number && safeTallyDate(row.voucherDate) === voucher.date));
    const data = {
      masterId: voucher.masterId,
      alterId: Math.trunc(voucher.alterId),
      date: voucher.date,
      voucherType: voucher.type,
      baseType: voucher.baseType,
      number: voucher.number,
      party: voucher.party,
      narration: voucher.narration,
      amount: dec(voucher.amount),
      cancelled: voucher.cancelled,
      optional: voucher.optional,
      ledgerEntries: voucher.ledgerEntries as Prisma.InputJsonValue,
      inventoryEntries: voucher.inventoryEntries as Prisma.InputJsonValue,
      origin: draft ? "TAXONE" : "TALLY",
      voucherDraftId: draft?.id ?? null,
      pullJobId: jobId,
      syncedAt: now,
    };
    await prisma.tallyVoucher.upsert({
      where: { workspaceId_companyName_guid: { workspaceId, companyName, guid: voucher.guid } },
      create: { workspaceId, companyName, guid: voucher.guid, ...data },
      update: data,
    });
  }
  return { vouchers: vouchers.length };
}

function safeTallyDate(value: string): string {
  try {
    return tallyDate(value);
  } catch {
    return value.replaceAll("-", "");
  }
}

type PullResult = { full: boolean; fromDate: string; toDate: string; maxAlterId: number; counts: Record<string, number> };

export function readPullResult(result: unknown): PullResult | null {
  const parsed = z.object({
    full: z.boolean().default(false),
    fromDate: z.string().default(""),
    toDate: z.string().default(""),
    maxAlterId: z.number().default(0),
    counts: z.record(z.string(), z.number()).default({}),
  }).safeParse(result);
  return parsed.success ? parsed.data : null;
}

/** Called when the connector reports the pull finished: drops what Tally no longer has and records the sync. */
export async function finishPull(workspaceId: string, jobId: string, payload: Prisma.JsonValue, result: unknown) {
  const companyName = jobCompany(payload);
  const pull = readPullResult(result);
  if (!companyName || !pull) {
    return;
  }
  const touched = (count: number | undefined, seen: number) => typeof count === "number" && count === seen;
  const [ledgersSeen, groupsSeen, stockSeen] = await Promise.all([
    prisma.tallyLedger.count({ where: { workspaceId, companyName, pullJobId: jobId } }),
    prisma.tallyGroup.count({ where: { workspaceId, companyName, pullJobId: jobId } }),
    prisma.tallyStockItem.count({ where: { workspaceId, companyName, pullJobId: jobId } }),
  ]);
  // Masters are always read in full, so anything this pull did not touch was deleted in Tally.
  if (touched(pull.counts.ledgers, ledgersSeen) && ledgersSeen > 0) {
    await prisma.tallyLedger.deleteMany({ where: { workspaceId, companyName, OR: [{ pullJobId: { not: jobId } }, { pullJobId: null }] } });
  }
  if (touched(pull.counts.groups, groupsSeen)) {
    await prisma.tallyGroup.deleteMany({ where: { workspaceId, companyName, OR: [{ pullJobId: { not: jobId } }, { pullJobId: null }] } });
  }
  if (touched(pull.counts.stockItems, stockSeen)) {
    await prisma.tallyStockItem.deleteMany({ where: { workspaceId, companyName, OR: [{ pullJobId: { not: jobId } }, { pullJobId: null }] } });
  }
  if (pull.full && /^\d{8}$/.test(pull.fromDate) && /^\d{8}$/.test(pull.toDate)) {
    const vouchersSeen = await prisma.tallyVoucher.count({ where: { workspaceId, companyName, pullJobId: jobId } });
    if (touched(pull.counts.vouchers, vouchersSeen)) {
      await prisma.tallyVoucher.deleteMany({
        where: { workspaceId, companyName, date: { gte: pull.fromDate, lte: pull.toDate }, OR: [{ pullJobId: { not: jobId } }, { pullJobId: null }] },
      });
    }
  }
  const sync = await prisma.tallySync.findUnique({ where: { workspaceId_companyName: { workspaceId, companyName } } });
  const voucherTotal = await prisma.tallyVoucher.count({ where: { workspaceId, companyName } });
  const now = new Date();
  const counts = { ...pull.counts, vouchersStored: voucherTotal, vouchersLastPull: pull.counts.vouchers ?? 0 };
  const lastAlterId = pull.full ? pull.maxAlterId : Math.max(sync?.lastAlterId ?? 0, pull.maxAlterId);
  await prisma.tallySync.upsert({
    where: { workspaceId_companyName: { workspaceId, companyName } },
    create: { workspaceId, companyName, lastAlterId, counts, lastPullAt: now, lastFullAt: pull.full ? now : null, lastError: null },
    update: { lastAlterId, counts, lastPullAt: now, ...(pull.full ? { lastFullAt: now } : {}), lastError: null },
  });
}

export async function failPull(workspaceId: string, payload: Prisma.JsonValue, error: string) {
  const companyName = jobCompany(payload);
  if (!companyName) {
    return;
  }
  await prisma.tallySync.upsert({
    where: { workspaceId_companyName: { workspaceId, companyName } },
    create: { workspaceId, companyName, lastError: error },
    update: { lastError: error },
  });
}

function pullMinutes(): number {
  const value = Number(process.env.TALLY_PULL_MINUTES ?? "10");
  return Number.isFinite(value) ? value : 10;
}

const lastScheduled = new Map<string, number>();

/** Queues a pull for each linked Tally company when the last one is older than TALLY_PULL_MINUTES (default 10). */
export async function scheduleAutoPulls(workspaceId: string, now = new Date()) {
  const minutes = pullMinutes();
  if (minutes <= 0) {
    return;
  }
  const last = lastScheduled.get(workspaceId) ?? 0;
  if (now.getTime() - last < 30_000) {
    return;
  }
  lastScheduled.set(workspaceId, now.getTime());
  const links = await prisma.tallyLink.findMany({ where: { workspaceId }, orderBy: { updatedAt: "asc" } });
  const companies = new Map<string, string>();
  for (const link of links) {
    if (!companies.has(link.companyName)) {
      companies.set(link.companyName, link.clientId);
    }
  }
  for (const [companyName, clientId] of companies) {
    const sync = await prisma.tallySync.findUnique({ where: { workspaceId_companyName: { workspaceId, companyName } } });
    if (sync?.lastAttemptAt && now.getTime() - sync.lastAttemptAt.getTime() < minutes * 60_000) {
      continue;
    }
    await queuePullJob(workspaceId, clientId, companyName, sync, false, now);
  }
}

async function queuePullJob(
  workspaceId: string,
  clientId: string | null,
  companyName: string,
  sync: { lastAlterId: number; lastFullAt: Date | null } | null,
  forceFull: boolean,
  now = new Date(),
) {
  const open = await prisma.tallyJob.findFirst({
    where: { workspaceId, type: "PULL_BOOKS", status: { in: ["QUEUED", "CLAIMED"] }, payload: { path: ["companyName"], equals: companyName } },
  });
  if (open) {
    return open;
  }
  const dayOld = !sync?.lastFullAt || now.getTime() - sync.lastFullAt.getTime() > 24 * 60 * 60_000;
  const full = forceFull || dayOld || !sync?.lastAlterId;
  const job = await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId,
      type: "PULL_BOOKS",
      payload: { companyName, full, afterAlterId: full ? 0 : sync?.lastAlterId ?? 0 },
    },
  });
  await prisma.tallySync.upsert({
    where: { workspaceId_companyName: { workspaceId, companyName } },
    create: { workspaceId, companyName, lastAttemptAt: now },
    update: { lastAttemptAt: now },
  });
  return job;
}

async function linkedCompany(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const link = await prisma.tallyLink.findUnique({ where: { clientId: client.id } });
  return { client, companyName: link?.companyName ?? "" };
}

/** "Sync now": a full pull for the client's Tally company. */
export async function queuePullNow(workspaceId: string, clientId: string, viewer: Viewer) {
  const { client, companyName } = await linkedCompany(workspaceId, clientId, viewer);
  if (!companyName) {
    throw new ChatError("Link this client to a Tally company first.", 400);
  }
  const sync = await prisma.tallySync.findUnique({ where: { workspaceId_companyName: { workspaceId, companyName } } });
  return queuePullJob(workspaceId, client.id, companyName, sync, true);
}

const n = (value: Prisma.Decimal | number) => Number(value);

export async function tallyBooks(
  workspaceId: string,
  clientId: string,
  viewer: Viewer,
  options: { q?: string; from?: string; to?: string } = {},
) {
  const { companyName } = await linkedCompany(workspaceId, clientId, viewer);
  if (!companyName) {
    return { companyName: "", sync: null, pending: null, ledgers: [], vouchers: [], stock: [], totals: null };
  }
  const q = options.q?.trim() ?? "";
  const nameFilter = q ? { contains: q, mode: "insensitive" as const } : undefined;
  const [sync, pending, ledgers, vouchers, stock, voucherCount] = await Promise.all([
    prisma.tallySync.findUnique({ where: { workspaceId_companyName: { workspaceId, companyName } } }),
    prisma.tallyJob.findFirst({
      where: { workspaceId, type: "PULL_BOOKS", status: { in: ["QUEUED", "CLAIMED"] }, payload: { path: ["companyName"], equals: companyName } },
      select: { id: true, status: true, createdAt: true },
    }),
    prisma.tallyLedger.findMany({
      where: { workspaceId, companyName, guid: { not: null }, ...(nameFilter ? { name: nameFilter } : {}) },
      orderBy: { name: "asc" },
      take: 500,
    }),
    prisma.tallyVoucher.findMany({
      where: {
        workspaceId,
        companyName,
        ...(q ? { OR: [{ party: nameFilter }, { number: nameFilter }, { voucherType: nameFilter }] } : {}),
        ...(options.from || options.to ? { date: { ...(options.from ? { gte: options.from } : {}), ...(options.to ? { lte: options.to } : {}) } } : {}),
      },
      orderBy: [{ date: "desc" }, { alterId: "desc" }],
      take: 200,
    }),
    prisma.tallyStockItem.findMany({ where: { workspaceId, companyName, ...(nameFilter ? { name: nameFilter } : {}) }, orderBy: { name: "asc" }, take: 500 }),
    prisma.tallyVoucher.count({ where: { workspaceId, companyName } }),
  ]);
  const allLedgers = await prisma.tallyLedger.findMany({ where: { workspaceId, companyName, guid: { not: null } }, select: { primaryGroup: true, closingBalance: true } });
  const sumOf = (group: string, sign: 1 | -1) => allLedgers
    .filter((ledger) => ledger.primaryGroup === group && sign * n(ledger.closingBalance) > 0)
    .reduce((sum, ledger) => sum + Math.abs(n(ledger.closingBalance)), 0);
  return {
    companyName,
    sync: sync
      ? {
          lastPullAt: sync.lastPullAt?.toISOString() ?? null,
          lastFullAt: sync.lastFullAt?.toISOString() ?? null,
          lastAttemptAt: sync.lastAttemptAt?.toISOString() ?? null,
          lastError: sync.lastError,
          balanceDate: sync.balanceDate,
          booksFrom: sync.booksFrom,
          lastAlterId: sync.lastAlterId,
          counts: (sync.counts ?? {}) as Record<string, number>,
        }
      : null,
    pending: pending ? { id: pending.id, status: pending.status, createdAt: pending.createdAt.toISOString() } : null,
    totals: {
      ledgers: allLedgers.length,
      vouchers: voucherCount,
      stockItems: await prisma.tallyStockItem.count({ where: { workspaceId, companyName } }),
      receivable: sumOf("Sundry Debtors", -1),
      payable: sumOf("Sundry Creditors", 1),
    },
    ledgers: ledgers.map((ledger) => ({
      id: ledger.id,
      name: ledger.name,
      parent: ledger.parent,
      category: ledger.primaryGroup,
      opening: n(ledger.openingBalance),
      closing: n(ledger.closingBalance),
      gstin: ledger.gstin,
      state: ledger.state,
    })),
    vouchers: vouchers.map((voucher) => ({
      id: voucher.id,
      date: voucher.date,
      type: voucher.voucherType,
      baseType: voucher.baseType,
      number: voucher.number,
      party: voucher.party,
      amount: n(voucher.amount),
      origin: voucher.origin,
      cancelled: voucher.cancelled,
      narration: voucher.narration,
      lines: Array.isArray(voucher.ledgerEntries) ? voucher.ledgerEntries.length : 0,
      items: Array.isArray(voucher.inventoryEntries) ? voucher.inventoryEntries.length : 0,
    })),
    stock: stock.map((item) => ({
      id: item.id,
      name: item.name,
      parent: item.parent,
      unit: item.unit,
      closingQty: n(item.closingQty),
      closingRate: n(item.closingRate),
      closingValue: n(item.closingValue),
    })),
  };
}
