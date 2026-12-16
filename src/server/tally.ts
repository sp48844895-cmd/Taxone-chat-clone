import "server-only";

import { createHash, randomBytes } from "crypto";

import type { Prisma, TallyJobType, VoucherKind } from "@prisma/client";

import { prisma } from "@/lib/db";
import {
  missingLedgers,
  parseVoucherCsv,
  tallyDate,
  type LedgerRef,
} from "@/lib/tally/mapping";
import { postingKey } from "@/lib/tally/posting";
import { clientScope, type Viewer } from "@/server/access";
import { describeLedger, markUndone, recordCreated, resolveCompany, voucherTypeName } from "@/server/autopost";
import { notifyPostedJob } from "@/server/receipt";
import { ChatError } from "@/server/errors";
import { failPull, finishPull, scheduleAutoPulls } from "@/server/tally-pull";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be set to at least 16 characters.");
  }
  return secret;
}

export function hashConnectorToken(token: string): string {
  return createHash("sha256").update(`${sessionSecret()}:connector:${token}`).digest("hex");
}

export async function createConnectorToken(workspaceId: string, label: string) {
  const token = `prq_${randomBytes(24).toString("base64url")}`;
  const row = await prisma.connectorToken.create({
    data: { workspaceId, label: label.trim() || "Tally PC", tokenHash: hashConnectorToken(token) },
  });
  return { id: row.id, token, label: row.label, createdAt: row.createdAt.toISOString() };
}

export async function listConnectorTokens(workspaceId: string) {
  const rows = await prisma.connectorToken.findMany({
    where: { workspaceId, revokedAt: null },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function revokeConnectorToken(workspaceId: string, tokenId: string): Promise<void> {
  const row = await prisma.connectorToken.findFirst({ where: { id: tokenId, workspaceId, revokedAt: null } });
  if (!row) {
    throw new ChatError("Connector token not found.", 404);
  }
  await prisma.connectorToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
}

export async function workspaceFromConnectorToken(token: string) {
  if (!token) {
    return null;
  }
  let tokenHash: string;
  try {
    tokenHash = hashConnectorToken(token);
  } catch {
    return null;
  }
  const row = await prisma.connectorToken.findFirst({
    where: { tokenHash, revokedAt: null },
  });
  if (!row) {
    return null;
  }
  await prisma.connectorToken.update({ where: { id: row.id }, data: { lastSeenAt: new Date() } });
  return row;
}

async function requireVisibleClient(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  return client;
}

export async function tallySnapshot(workspaceId: string, clientId: string | null, viewer: Viewer) {
  const clients = await prisma.client.findMany({
    where: clientScope(workspaceId, viewer),
    orderBy: { name: "asc" },
    select: { id: true, name: true, phone: true },
  });
  const companies = await prisma.tallyCompany.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
  });
  if (!clientId) {
    return { clients, companies: companies.map((company) => company.name), link: null, ledgers: [], vouchers: [], jobs: [], audit: [] };
  }
  const client = await requireVisibleClient(workspaceId, clientId, viewer);
  const [link, vouchers, jobs, audit] = await Promise.all([
    prisma.tallyLink.findUnique({ where: { clientId: client.id } }),
    prisma.voucherDraft.findMany({ where: { clientId: client.id }, orderBy: { createdAt: "asc" } }),
    prisma.tallyJob.findMany({
      where: { workspaceId, clientId: client.id },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
    prisma.tallyAudit.findMany({
      where: { workspaceId, clientId: client.id },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);
  const ledgers = link
    ? await prisma.tallyLedger.findMany({
        where: { workspaceId, companyName: link.companyName },
        orderBy: { name: "asc" },
      })
    : [];
  return {
    clients,
    companies: companies.map((company) => company.name),
    link: link ? { companyName: link.companyName } : null,
    ledgers: ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent })),
    vouchers: vouchers.map(serializeVoucher),
    jobs: jobs.map((job) => ({
      id: job.id,
      type: job.type,
      status: job.status,
      error: job.error,
      createdAt: job.createdAt.toISOString(),
    })),
    audit: audit.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      name: entry.name,
      undoneAt: entry.undoneAt?.toISOString() ?? null,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
}

export async function linkCompany(workspaceId: string, clientId: string, companyName: string, viewer: Viewer) {
  await requireVisibleClient(workspaceId, clientId, viewer);
  const name = companyName.trim();
  if (!name) {
    throw new ChatError("Choose a Tally company.", 400);
  }
  await prisma.tallyLink.upsert({
    where: { clientId },
    create: { workspaceId, clientId, companyName: name },
    update: { companyName: name },
  });
}

export async function enqueueTallyJob(
  workspaceId: string,
  clientId: string,
  type: "LIST_COMPANIES" | "FETCH_LEDGERS",
  viewer: Viewer,
) {
  const client = clientId ? await requireVisibleClient(workspaceId, clientId, viewer) : null;
  if (type === "FETCH_LEDGERS") {
    const link = client ? await prisma.tallyLink.findUnique({ where: { clientId: client.id } }) : null;
    if (!link) {
      throw new ChatError("Link this client to a Tally company before fetching ledgers.", 400);
    }
    return prisma.tallyJob.create({
      data: {
        workspaceId,
        clientId: client?.id,
        type,
        payload: { companyName: link.companyName },
      },
    });
  }
  return prisma.tallyJob.create({
    data: { workspaceId, clientId: client?.id, type, payload: {} },
  });
}

export async function importVoucherRows(workspaceId: string, clientId: string, csv: string, viewer: Viewer) {
  const client = await requireVisibleClient(workspaceId, clientId, viewer);
  let rows;
  try {
    rows = parseVoucherCsv(csv);
  } catch (error) {
    throw new ChatError(error instanceof Error ? error.message : "Those rows could not be read.", 400);
  }
  for (const row of rows) {
    const dedupeKey = postingKey([row.voucherNumber, row.voucherDate, row.partyLedger, row.amount]);
    const existing = await prisma.voucherDraft.findFirst({ where: { workspaceId, dedupeKey } });
    if (existing) {
      continue;
    }
    await prisma.voucherDraft.create({
      data: {
        workspaceId,
        clientId: client.id,
        kind: row.kind,
        voucherDate: row.voucherDate,
        voucherNumber: row.voucherNumber,
        partyLedger: row.partyLedger,
        accountLedger: row.accountLedger,
        amount: row.amount,
        narration: `Practiq import for ${client.name}`,
        dedupeKey,
        source: "MANUAL",
        status: "DRAFT",
        lines: { create: [{ description: row.accountLedger, amount: row.amount }] },
      },
    });
  }
}

export async function pushVouchers(workspaceId: string, clientId: string, voucherIds: string[], viewer: Viewer) {
  const client = await requireVisibleClient(workspaceId, clientId, viewer);
  const company = await resolveCompany(workspaceId, client);
  const vouchers = await prisma.voucherDraft.findMany({
    where: { id: { in: voucherIds }, clientId: client.id, status: { in: ["DRAFT", "FAILED"] } },
  });
  if (vouchers.length === 0) {
    throw new ChatError("Choose at least one draft or failed voucher.", 400);
  }
  const ledgers = await prisma.tallyLedger.findMany({
    where: { workspaceId, companyName: company.companyName },
  });
  const ledgerRefs: LedgerRef[] = ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent }));
  const ledgersToCreate = missingLedgers(vouchers, ledgerRefs);
  const parties = vouchers.map((voucher) => ({
    name: voucher.partyLedger,
    gstin: voucher.partyLedger.toLowerCase() === client.name.toLowerCase() ? (client.gstin ?? "") : "",
  }));
  const job = await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId: client.id,
      type: "PUSH_VOUCHERS",
      payload: {
        companyName: company.companyName,
        ensureCompany: company.ensureCompany,
        voucherTypes: [...new Set(vouchers.map((voucher) => voucherTypeName(voucher.kind)))],
        ledgersToCreate: ledgersToCreate.map((ledger) => describeLedger(ledger, parties)),
        vouchers: vouchers.map((voucher) => ({
          id: voucher.id,
          kind: voucher.kind,
          date: tallyDate(voucher.voucherDate),
          number: voucher.voucherNumber,
          partyLedger: voucher.partyLedger,
          accountLedger: voucher.accountLedger,
          amount: voucher.amount,
          narration: voucher.narration,
          dedupeKey: voucher.dedupeKey,
        })),
      },
    },
  });
  await prisma.voucherDraft.updateMany({
    where: { id: { in: vouchers.map((voucher) => voucher.id) } },
    data: { status: "QUEUED", error: null },
  });
  return job.id;
}

export async function claimNextJob(workspaceId: string) {
  try {
    await scheduleAutoPulls(workspaceId);
  } catch (error) {
    console.error("[tally] could not queue the automatic pull", error);
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.tallyJob.updateMany({
      where: { workspaceId, status: "FAILED", attempts: { lt: 3 }, type: "PUSH_VOUCHERS" },
      data: { status: "QUEUED", error: null },
    });
    const job = await prisma.tallyJob.findFirst({
      where: {
        workspaceId,
        OR: [{ status: "QUEUED" }, { status: "CLAIMED", claimedAt: { lt: staleBefore } }],
      },
      orderBy: { createdAt: "asc" },
    });
    if (!job) {
      return null;
    }
    const claimed = await prisma.tallyJob.updateMany({
      where: { id: job.id, status: job.status, updatedAt: job.updatedAt },
      data: { status: "CLAIMED", claimedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claimed.count === 1) {
      return { id: job.id, type: job.type, payload: job.payload };
    }
  }
  return null;
}

export async function completeJob(
  workspaceId: string,
  jobId: string,
  body: { ok: boolean; result?: unknown; error?: string },
) {
  const job = await prisma.tallyJob.findFirst({ where: { id: jobId, workspaceId } });
  if (!job) {
    throw new ChatError("Job not found.", 404);
  }
  if (!body.ok) {
    await prisma.tallyJob.update({
      where: { id: job.id },
      data: { status: "FAILED", error: body.error || "The connector reported a failure.", finishedAt: new Date(), result: emptyJson(body.result) },
    });
    await prisma.syncLog.create({
      data: { workspaceId, clientId: job.clientId, jobId: job.id, status: "FAILED", message: body.error || "The connector reported a failure." },
    });
    if (job.type === "PULL_BOOKS") {
      await failPull(workspaceId, job.payload, body.error || "The connector reported a failure.");
    }
    if (job.type === "PUSH_VOUCHERS") {
      await prisma.voucherDraft.updateMany({
        where: { clientId: job.clientId ?? "", status: "QUEUED" },
        data: { status: "FAILED", error: body.error || "The connector reported a failure." },
      });
      await prisma.registerRow.updateMany({
        where: { id: { in: readRegisterRowIds(job.payload) }, status: "QUEUED" },
        data: { status: "FAILED", error: body.error || "The connector reported a failure." },
      });
    }
    return;
  }
  if (job.type === "PULL_BOOKS") {
    await finishPull(workspaceId, job.id, job.payload, body.result);
  } else {
    await applyJobResult(job.type, workspaceId, job.clientId, body.result);
  }
  if (job.type === "UNDO") {
    await markUndone(workspaceId, job.payload);
  }
  if (job.type === "PUSH_VOUCHERS") {
    await recordCreated(workspaceId, job.clientId, job.id, body.result);
  }
  const partyRows = readRegisterRowIds(job.payload);
  if (partyRows.length > 0) {
    await prisma.registerRow.updateMany({
      where: { id: { in: partyRows }, voucherDraftId: null, status: "QUEUED" },
      data: { status: "PUSHED", error: null },
    });
  }
  await prisma.tallyJob.update({
    where: { id: job.id },
    data: { status: "SUCCEEDED", error: null, finishedAt: new Date(), result: emptyJson(body.result) },
  });
  if (job.type === "PUSH_VOUCHERS") {
    await prisma.syncLog.create({
      data: { workspaceId, clientId: job.clientId, jobId: job.id, status: "SUCCEEDED", message: "Connector finished the push." },
    });
    try {
      await notifyPostedJob(workspaceId, job.id);
    } catch (error) {
      console.error(error);
    }
  }
}

async function applyJobResult(type: TallyJobType, workspaceId: string, clientId: string | null, result: unknown) {
  if (type === "LIST_COMPANIES") {
    const companies = readStringArray(result, "companies");
    await prisma.$transaction([
      prisma.tallyCompany.deleteMany({ where: { workspaceId } }),
      prisma.tallyCompany.createMany({ data: companies.map((name) => ({ workspaceId, name })) }),
    ]);
    return;
  }
  if (type === "FETCH_LEDGERS") {
    const companyName = clientId
      ? (await prisma.tallyLink.findUnique({ where: { clientId } }))?.companyName
      : null;
    if (!companyName) {
      return;
    }
    const ledgers = readLedgers(result);
    // Keep balances and party details a pull stored; only names and parents come from this list.
    const names = ledgers.map((ledger) => ledger.name);
    await prisma.$transaction([
      prisma.tallyLedger.deleteMany({ where: { workspaceId, companyName, name: { notIn: names } } }),
      ...ledgers.map((ledger) => prisma.tallyLedger.upsert({
        where: { workspaceId_companyName_name: { workspaceId, companyName, name: ledger.name } },
        create: { workspaceId, companyName, name: ledger.name, parent: ledger.parent },
        update: { parent: ledger.parent },
      })),
    ]);
    return;
  }
  const outcomes = readVoucherOutcomes(result);
  for (const outcome of outcomes) {
    await prisma.voucherDraft.updateMany({
      where: { id: outcome.id, workspaceId },
      data: outcome.ok
        ? { status: "PUSHED", tallyVoucherId: outcome.tallyVoucherId, error: null }
        : { status: "FAILED", error: outcome.error || "Tally rejected the voucher." },
    });
    await prisma.bankTransaction.updateMany({
      where: { voucherDraftId: outcome.id },
      data: outcome.ok
        ? { status: "PUSHED", error: null }
        : { status: "FAILED", error: outcome.error || "Tally rejected the voucher." },
    });
    await prisma.registerRow.updateMany({
      where: { voucherDraftId: outcome.id },
      data: outcome.ok
        ? { status: "PUSHED", error: null }
        : { status: "FAILED", error: outcome.error || "Tally rejected the voucher." },
    });
  }
}

function serializeVoucher(voucher: {
  id: string;
  kind: VoucherKind;
  voucherDate: string;
  voucherNumber: string;
  partyLedger: string;
  accountLedger: string;
  amount: string;
  status: string;
  error: string | null;
  tallyVoucherId: string | null;
}) {
  return {
    id: voucher.id,
    kind: voucher.kind,
    voucherDate: voucher.voucherDate,
    voucherNumber: voucher.voucherNumber,
    partyLedger: voucher.partyLedger,
    accountLedger: voucher.accountLedger,
    amount: voucher.amount,
    status: voucher.status,
    error: voucher.error,
    tallyVoucherId: voucher.tallyVoucherId,
  };
}

function emptyJson(value: unknown): Prisma.InputJsonValue {
  if (value && typeof value === "object") {
    return value as Prisma.InputJsonValue;
  }
  return {};
}

function readRegisterRowIds(payload: Prisma.JsonValue): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("registerRowIds" in payload)) {
    return [];
  }
  const value = payload.registerRowIds;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readStringArray(result: unknown, key: string): string[] {
  if (!result || typeof result !== "object" || !(key in result)) {
    return [];
  }
  const value = (result as Record<string, unknown>)[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readLedgers(result: unknown): LedgerRef[] {
  if (!result || typeof result !== "object" || !("ledgers" in result)) {
    return [];
  }
  const value = (result as { ledgers?: unknown }).ledgers;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const name = "name" in item && typeof item.name === "string" ? item.name.trim() : "";
    const parent = "parent" in item && typeof item.parent === "string" ? item.parent.trim() : "";
    return name ? [{ name, parent }] : [];
  });
}

function readVoucherOutcomes(result: unknown) {
  if (!result || typeof result !== "object" || !("vouchers" in result) || !Array.isArray(result.vouchers)) {
    return [];
  }
  return result.vouchers.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string") {
      return [];
    }
    return [{
      id: record.id,
      ok: record.ok === true,
      tallyVoucherId: typeof record.tallyVoucherId === "string" ? record.tallyVoucherId : null,
      error: typeof record.error === "string" ? record.error : null,
    }];
  });
}
