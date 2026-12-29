import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import type { VoucherKind } from "@/lib/tally/mapping";
import { stateFromGstin } from "@/lib/books/helpers";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

export async function resolveCompany(workspaceId: string, client: { id: string; name: string }) {
  const link = await prisma.tallyLink.findUnique({ where: { clientId: client.id } });
  if (link) {
    return { companyName: link.companyName, ensureCompany: false };
  }
  const companies = await prisma.tallyCompany.findMany({ where: { workspaceId } });
  const needle = client.name.toLowerCase();
  const match = companies.find((company) => {
    const name = company.name.toLowerCase();
    return name.includes(needle) || needle.includes(name);
  });
  const companyName = match?.name ?? client.name;
  await prisma.tallyLink.upsert({
    where: { clientId: client.id },
    create: { workspaceId, clientId: client.id, companyName },
    update: { companyName },
  });
  return { companyName, ensureCompany: !match };
}

export function voucherTypeName(kind: VoucherKind): string {
  switch (kind) {
    case "SALES":
      return "Sales";
    case "PURCHASE":
      return "Purchase";
    case "PAYMENT":
      return "Payment";
    case "RECEIPT":
      return "Receipt";
    case "CONTRA":
      return "Contra";
    case "CREDIT_NOTE":
      return "Credit Note";
    case "DEBIT_NOTE":
      return "Debit Note";
    case "JOURNAL":
      return "Journal";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function describeLedger(
  ledger: { name: string; parent: string },
  parties: { name: string; gstin: string }[],
) {
  const party = parties.find((item) => item.gstin && item.name.toLowerCase() === ledger.name.toLowerCase());
  const gstin = ledger.parent.startsWith("Sundry") ? (party?.gstin ?? "") : "";
  return {
    name: ledger.name,
    parent: ledger.parent,
    gstin,
    state: gstin ? stateFromGstin(gstin) : "",
    dutyHead: dutyHead(ledger.name),
  };
}

export async function recordCreated(
  workspaceId: string,
  clientId: string | null,
  jobId: string,
  result: unknown,
) {
  for (const item of readCreated(result)) {
    await prisma.tallyAudit.create({
      data: {
        workspaceId,
        clientId,
        jobId,
        kind: item.kind,
        name: item.name,
        dedupeKey: item.dedupeKey,
        undo: item.undo,
      },
    });
  }
}

export async function queueUndo(workspaceId: string, auditId: string, viewer: Viewer) {
  const audit = await prisma.tallyAudit.findFirst({ where: { id: auditId, workspaceId } });
  if (!audit) {
    throw new ChatError("That Tally change is not on this desk.", 404);
  }
  if (audit.undoneAt) {
    throw new ChatError("That change was already undone.", 400);
  }
  if (audit.clientId) {
    const client = await prisma.client.findFirst({ where: { id: audit.clientId, ...clientScope(workspaceId, viewer) } });
    if (!client) {
      throw new ChatError("Client not found.", 404);
    }
  }
  const undo = readUndo(audit.undo);
  const link = audit.clientId ? await prisma.tallyLink.findUnique({ where: { clientId: audit.clientId } }) : null;
  const companyName = undo.kind === "COMPANY" ? undo.name : link?.companyName;
  if (!companyName) {
    throw new ChatError("Link a Tally company before undoing this change.", 400);
  }
  await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId: audit.clientId,
      type: "UNDO",
      payload: { companyName, auditIds: [audit.id], items: [undo] },
    },
  });
}

export async function markUndone(workspaceId: string, payload: Prisma.JsonValue) {
  const ids = readAuditIds(payload);
  if (ids.length === 0) {
    return;
  }
  await prisma.tallyAudit.updateMany({
    where: { id: { in: ids }, workspaceId, undoneAt: null },
    data: { undoneAt: new Date() },
  });
}

function dutyHead(name: string): string {
  if (name === "CGST") {
    return "Central Tax";
  }
  if (name === "SGST") {
    return "State Tax";
  }
  if (name === "IGST") {
    return "Integrated Tax";
  }
  return "";
}

function readCreated(result: unknown): { kind: string; name: string; dedupeKey: string; undo: Prisma.InputJsonValue }[] {
  if (!result || typeof result !== "object" || !("created" in result) || !Array.isArray(result.created)) {
    return [];
  }
  return result.created.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const kind = typeof record.kind === "string" ? record.kind : "";
    const name = typeof record.name === "string" ? record.name : "";
    const undo = record.undo;
    if (!kind || !name || !undo || typeof undo !== "object") {
      return [];
    }
    return [{
      kind,
      name,
      dedupeKey: typeof record.dedupeKey === "string" ? record.dedupeKey : "",
      undo: undo as Prisma.InputJsonValue,
    }];
  });
}

function readUndo(value: Prisma.JsonValue): { kind: string; name: string; date?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ChatError("This change has no undo details.", 400);
  }
  const kind = "kind" in value && typeof value.kind === "string" ? value.kind : "";
  const name = "name" in value && typeof value.name === "string" ? value.name : "";
  const date = "date" in value && typeof value.date === "string" ? value.date : undefined;
  if (!kind || !name) {
    throw new ChatError("This change has no undo details.", 400);
  }
  return date ? { kind, name, date } : { kind, name };
}

function readAuditIds(payload: Prisma.JsonValue): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("auditIds" in payload)) {
    return [];
  }
  const value = payload.auditIds;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
