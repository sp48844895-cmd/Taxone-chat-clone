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
import { postingKey } from "@/lib/books/helpers";
import { clientScope, type Viewer } from "@/server/access";
import { describeLedger, markUndone, recordCreated, resolveCompany, voucherTypeName } from "@/server/autopost";
import { notifyPostedJob } from "@/server/receipt";
import { ChatError } from "@/server/errors";
import { failPull, finishPull, scheduleAutoPulls } from "@/server/tally-pull";
import { groupFor } from "@/lib/ledger/chart";
import { deriveLines } from "@/lib/ledger/derive";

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
  const [link, vouchers, jobs, audit, tokens] = await Promise.all([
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
    prisma.connectorToken.findMany({ where: { workspaceId, revokedAt: null }, select: { lastSeenAt: true } }),
  ]);
  const seen = tokens.map((token) => token.lastSeenAt?.getTime() ?? 0);
  const lastSeen = seen.length ? Math.max(...seen) : 0;
  const pushJobs = await prisma.tallyJob.findMany({
    where: { workspaceId, clientId: client.id, type: "PUSH_VOUCHERS" },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, status: true, error: true, attempts: true, payload: true, createdAt: true },
  });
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
    connector: {
      tokens: tokens.length,
      lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null,
      online: lastSeen > 0 && Date.now() - lastSeen < 90_000,
    },
    ledgers: ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent })),
    vouchers: vouchers.map((voucher) => ({ ...serializeVoucher(voucher), queue: queueState(voucher, pushJobs) })),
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

type PushJobRow = { id: string; status: string; error: string | null; attempts: number; payload: Prisma.JsonValue };

function jobVoucherIdsOf(payload: Prisma.JsonValue): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.vouchers)) {
    return [];
  }
  return payload.vouchers.flatMap((item) => (item && typeof item === "object" && !Array.isArray(item) && typeof item.id === "string" ? [item.id] : []));
}

/** Why a QUEUED voucher is still waiting, from the push jobs that carry it. */
function queueState(voucher: { id: string; status: string }, jobs: PushJobRow[]) {
  if (voucher.status !== "QUEUED") {
    return null;
  }
  const mine = jobs.filter((job) => jobVoucherIdsOf(job.payload).includes(voucher.id));
  if (mine.some((job) => job.status === "CLAIMED")) {
    return { state: "SENDING", detail: "The connector is sending it to Tally now." };
  }
  if (mine.some((job) => job.status === "QUEUED")) {
    return { state: "WAITING", detail: "Waiting for the Tally connector." };
  }
  const failed = mine.find((job) => job.status === "FAILED");
  if (failed) {
    return { state: "STOPPED", detail: failed.error || "The push failed." };
  }
  return { state: "NO_JOB", detail: "No push is waiting for this voucher. Select it and press Push selected." };
}

function taxesOf(voucher: { cgst: string; sgst: string; igst: string }) {
  return [
    Number(voucher.cgst) > 0 ? { ledger: "CGST", amount: voucher.cgst } : null,
    Number(voucher.sgst) > 0 ? { ledger: "SGST", amount: voucher.sgst } : null,
    Number(voucher.igst) > 0 ? { ledger: "IGST", amount: voucher.igst } : null,
  ].filter((item): item is { ledger: string; amount: string } => item !== null);
}

function taxLedgerNames(voucher: { cgst: string; sgst: string; igst: string }): string[] {
  return taxesOf(voucher).map((tax) => tax.ledger);
}

/**
 * Queues the selected vouchers for the connector. DRAFT and FAILED rows get a new push job.
 * QUEUED rows are already waiting: their waiting jobs are updated so missing ledgers are created
 * first, and a row whose push stopped is queued again. Rows already in Tally are left alone.
 */
export async function pushVouchers(workspaceId: string, clientId: string, voucherIds: string[], viewer: Viewer) {
  const client = await requireVisibleClient(workspaceId, clientId, viewer);
  const jobId = await queueVoucherPush(workspaceId, client, voucherIds);
  if (!jobId) {
    throw new ChatError("Choose at least one voucher that is not in Tally yet.", 400);
  }
  return jobId;
}

/**
 * Entries saved in Practiq for a company linked to Tally in AUTO mode are
 * sent to Tally without anyone pressing a button. Only entries made after
 * the company was linked are sent: linking never pushes old books into Tally.
 */
export async function queueAutoPushes(workspaceId: string): Promise<number> {
  const links = await prisma.tallyLink.findMany({
    where: { workspaceId, client: { tallyMode: "AUTO" } },
    include: { client: { select: { id: true, name: true, gstin: true } } },
  });
  let queued = 0;
  for (const link of links) {
    const waiting = await prisma.voucherDraft.findMany({
      where: { clientId: link.clientId, tallyVoucherId: null, status: { in: ["DRAFT", "PUSHED"] }, ledgerIssue: "", createdAt: { gt: link.updatedAt } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    if (waiting.length === 0) continue;
    const jobId = await queueVoucherPush(workspaceId, link.client, waiting.map((voucher) => voucher.id));
    if (jobId) queued += waiting.length;
  }
  return queued;
}

async function queueVoucherPush(workspaceId: string, client: { id: string; name: string; gstin: string | null }, voucherIds: string[]): Promise<string | null> {
  const company = await resolveCompany(workspaceId, client);
  // "Not in Tally yet" is a voucher without a Tally id. Its status alone
  // cannot say, because entries saved in Practiq are already PUSHED there.
  const vouchers = await prisma.voucherDraft.findMany({
    where: { id: { in: voucherIds }, clientId: client.id, tallyVoucherId: null, status: { not: "CANCELLED" } },
  });
  if (vouchers.length === 0) {
    return null;
  }
  const ledgers = await prisma.tallyLedger.findMany({
    where: { workspaceId, companyName: company.companyName },
  });
  const ledgerRefs: LedgerRef[] = ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent }));
  const known = new Set(ledgers.map((ledger) => ledger.name.trim().toLowerCase()));
  const parties = vouchers.map((voucher) => ({
    name: voucher.partyLedger,
    gstin: voucher.partyLedger.toLowerCase() === client.name.toLowerCase() ? (client.gstin ?? "") : "",
  }));
  const linesOf = (voucher: (typeof vouchers)[number]) => {
    const derived = deriveLines(voucher);
    return derived.ok ? derived.lines : [];
  };
  const ledgersFor = (rows: typeof vouchers) => {
    const list = missingLedgers(rows, ledgerRefs).map((ledger) => describeLedger(ledger, parties));
    // Every ledger the entry lines touch must exist in Tally, under the same
    // group our own chart puts it in.
    for (const row of rows) {
      for (const line of linesOf(row)) {
        const key = line.ledger.trim().toLowerCase();
        if (!known.has(key) && !list.some((ledger) => ledger.name.toLowerCase() === key)) {
          list.push(describeLedger({ name: line.ledger, parent: groupFor(line.ledger, line.side, line.group) }, parties));
        }
      }
    }
    for (const row of rows) {
      for (const name of taxLedgerNames(row)) {
        if (!known.has(name.toLowerCase()) && !list.some((ledger) => ledger.name.toLowerCase() === name.toLowerCase())) {
          list.push(describeLedger({ name, parent: "Duties & Taxes" }, parties));
        }
      }
    }
    return list;
  };
  const toPayloadVoucher = (voucher: (typeof vouchers)[number]) => {
    const taxes = taxesOf(voucher);
    return {
      id: voucher.id,
      kind: voucher.kind,
      date: tallyDate(voucher.voucherDate),
      number: voucher.voucherNumber,
      partyLedger: voucher.partyLedger,
      accountLedger: voucher.accountLedger,
      amount: voucher.amount,
      ...(taxes.length > 0 && voucher.taxable ? { taxable: voucher.taxable, taxes } : {}),
      // The exact debit and credit lines our ledger holds for this voucher.
      // The connector writes these as they are, so Tally and Practiq agree
      // line for line, for every voucher type.
      entries: linesOf(voucher).map((line) => ({
        ledger: line.ledger,
        debit: line.side === "DR",
        amount: (line.paise / 100).toFixed(2),
        party: line.ledger.trim().toLowerCase() === voucher.partyLedger.trim().toLowerCase(),
      })),
      narration: voucher.narration,
      dedupeKey: voucher.dedupeKey,
    };
  };

  const queued = vouchers.filter((voucher) => voucher.status === "QUEUED");
  const fresh = vouchers.filter((voucher) => voucher.status !== "QUEUED");
  const requeue: typeof vouchers = [...fresh];
  if (queued.length > 0) {
    const jobs = await prisma.tallyJob.findMany({
      where: { workspaceId, clientId: client.id, type: "PUSH_VOUCHERS", status: { in: ["QUEUED", "CLAIMED", "FAILED"] } },
      orderBy: { createdAt: "asc" },
    });
    for (const voucher of queued) {
      const mine = jobs.filter((job) => jobVoucherIdsOf(job.payload).includes(voucher.id));
      const waiting = mine.filter((job) => job.status === "QUEUED");
      if (waiting.length === 0) {
        if (!mine.some((job) => job.status === "CLAIMED")) {
          requeue.push(voucher);
        }
        continue;
      }
      for (const job of waiting) {
        const payload = job.payload as Prisma.JsonObject;
        const existing = Array.isArray(payload.ledgersToCreate) ? payload.ledgersToCreate : [];
        const names = new Set(existing.flatMap((item) => (item && typeof item === "object" && !Array.isArray(item) && typeof item.name === "string" ? [item.name.toLowerCase()] : [])));
        const add = ledgersFor([voucher]).filter((ledger) => !names.has(ledger.name.toLowerCase()));
        // Put the waiting push first in line so it runs on the next poll.
        await prisma.tallyJob.update({
          where: { id: job.id },
          data: { payload: { ...payload, ledgersToCreate: [...existing, ...add] } as Prisma.InputJsonValue, createdAt: new Date(0) },
        });
      }
    }
  }
  if (requeue.length === 0) {
    return "";
  }
  const job = await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId: client.id,
      type: "PUSH_VOUCHERS",
      payload: {
        companyName: company.companyName,
        ensureCompany: company.ensureCompany,
        voucherTypes: [...new Set(requeue.map((voucher) => voucherTypeName(voucher.kind)))],
        ledgersToCreate: ledgersFor(requeue),
        vouchers: requeue.map(toPayloadVoucher),
      },
    },
  });
  await prisma.voucherDraft.updateMany({
    where: { id: { in: requeue.map((voucher) => voucher.id) } },
    data: { status: "QUEUED", error: null },
  });
  return job.id;
}

/** Job types that only read from Tally. A read-only connector is given only these. */
const READ_ONLY_JOB_TYPES: TallyJobType[] = ["PULL_BOOKS", "LIST_COMPANIES", "FETCH_LEDGERS"];

export async function claimNextJob(workspaceId: string, options: { readOnly?: boolean } = {}) {
  const readOnly = options.readOnly === true;
  try {
    await scheduleAutoPulls(workspaceId);
  } catch (error) {
    console.error("[tally] could not queue the automatic pull", error);
  }
  if (!readOnly) {
    try {
      await queueAutoPushes(workspaceId);
    } catch (error) {
      console.error("[tally] could not queue the automatic push", error);
    }
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    if (!readOnly) {
      await prisma.tallyJob.updateMany({
        where: { workspaceId, status: "FAILED", attempts: { lt: 3 }, type: "PUSH_VOUCHERS" },
        data: { status: "QUEUED", error: null },
      });
    }
    const job = await prisma.tallyJob.findFirst({
      where: {
        workspaceId,
        ...(readOnly ? { type: { in: READ_ONLY_JOB_TYPES } } : {}),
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
        ? { status: "PUSHED", tallyVoucherId: outcome.tallyVoucherId || "posted", error: null }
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
