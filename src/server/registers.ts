import "server-only";

import type { Prisma, RegisterKind } from "@prisma/client";

import {
  extractWorkbook,
  looksLikeRegister,
  remapRows,
  type ColumnMapping,
  type Field,
  type RegisterRecord,
} from "@/lib/excel/extract";
import { gstSheetWorkbook, partyListCsv, purchaseRegisterCsv, salesRegisterWithMergedTitle } from "@/lib/excel/samples";
import { missingLedgers, tallyDate, type LedgerRef } from "@/lib/tally/mapping";
import { postingKey, registerConfidence, shouldAutoPost } from "@/lib/tally/posting";
import { clientScope, type Viewer } from "@/server/access";
import { describeLedger, resolveCompany, voucherTypeName } from "@/server/autopost";
import { ChatError } from "@/server/errors";
import { prisma } from "@/lib/db";

export async function listRegisters(workspaceId: string, clientId: string | null, viewer: Viewer) {
  const clients = await prisma.client.findMany({
    where: clientScope(workspaceId, viewer),
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  if (!clientId) {
    return { clients, imports: [] };
  }
  await visible(workspaceId, clientId, viewer);
  const imports = await prisma.registerImport.findMany({
    where: { clientId },
    orderBy: { createdAt: "desc" },
    include: { rows: true },
  });
  return { clients, imports: imports.map(serializeImport) };
}

export async function importUploadedRegister(
  workspaceId: string,
  clientId: string,
  file: { filename: string; bytes: Buffer },
  viewer: Viewer,
) {
  const client = await visible(workspaceId, clientId, viewer);
  if (!looksLikeRegister(file.filename)) {
    throw new ChatError("Upload an Excel workbook or CSV that is not a bank statement.", 400);
  }
  await saveExtract(workspaceId, client.id, file.filename, "UPLOAD", file.bytes);
}

export async function recordWhatsappRegister(
  workspaceId: string,
  clientId: string,
  messageId: string,
  filename: string | null,
): Promise<void> {
  if (!filename || !looksLikeRegister(filename)) {
    return;
  }
  const existing = await prisma.registerImport.findFirst({ where: { messageId } });
  if (existing) {
    return;
  }
  const sample = sampleForFilename(filename);
  if (!sample) {
    await prisma.registerImport.create({
      data: {
        workspaceId,
        clientId,
        messageId,
        source: "WHATSAPP",
        status: "NEEDS_FILE",
        filename,
        kind: "SALES",
        mappings: [],
        sources: [],
        rawHeaders: [],
        rawRows: [],
      },
    });
    return;
  }
  await saveExtract(workspaceId, clientId, filename, "WHATSAPP", sample, messageId);
}

export async function remapRegisterColumn(
  workspaceId: string,
  importId: string,
  field: Field,
  header: string,
  viewer: Viewer,
) {
  const record = await prisma.registerImport.findFirst({
    where: { id: importId, client: clientScope(workspaceId, viewer) },
    include: { rows: true },
  });
  if (!record) {
    throw new ChatError("Register not found.", 404);
  }
  if (record.rows.some((row) => row.status === "PUSHED" || row.status === "QUEUED")) {
    throw new ChatError("This register has already been sent to Tally, so its columns stay as posted.", 400);
  }
  const headers = readStrings(record.rawHeaders);
  const rawRows = readGrid(record.rawRows);
  const mappings = readMappings(record.mappings).filter((item) => item.field !== field && item.header !== header);
  mappings.push({ field, header, source: "LEARNED" });
  const rows = remapRows(headers, rawRows, mappings);
  await prisma.$transaction([
    prisma.registerRow.deleteMany({ where: { importId: record.id } }),
    prisma.registerImport.update({
      where: { id: record.id },
      data: {
        mappings: mappings as unknown as Prisma.InputJsonValue,
        rows: { create: rows.map((row) => rowData(record.workspaceId, record.clientId, row, mappings, record.kind)) },
      },
    }),
    prisma.columnMap.upsert({
      where: { clientId_fingerprint: { clientId: record.clientId, fingerprint: record.fingerprint } },
      create: {
        workspaceId,
        clientId: record.clientId,
        fingerprint: record.fingerprint,
        mappings: Object.fromEntries(mappings.map((item) => [item.header.trim().toLowerCase(), item.field])),
      },
      update: {
        mappings: Object.fromEntries(mappings.map((item) => [item.header.trim().toLowerCase(), item.field])),
      },
    }),
  ]);
}

export async function pushRegister(
  workspaceId: string,
  importId: string,
  rowIds: string[],
  viewer: Viewer,
) {
  const record = await prisma.registerImport.findFirst({
    where: { id: importId, client: clientScope(workspaceId, viewer) },
  });
  if (!record) {
    throw new ChatError("Register not found.", 404);
  }
  const client = await prisma.client.findUnique({ where: { id: record.clientId } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const company = await resolveCompany(workspaceId, client);
  const rows = await prisma.registerRow.findMany({
    where: { id: { in: rowIds }, importId: record.id, status: { in: ["PENDING", "FAILED"] } },
  });
  if (rows.length === 0) {
    throw new ChatError("Choose at least one row that has not been posted.", 400);
  }
  const ledgers = await prisma.tallyLedger.findMany({ where: { workspaceId, companyName: company.companyName } });
  const ledgerRefs: LedgerRef[] = ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent }));
  const parties = rows.map((row) => ({ name: row.party, gstin: row.gstin }));
  if (record.kind === "PARTY") {
    const ledgersToCreate = missingLedgers(
      rows.map((row) => ({ partyLedger: row.party, accountLedger: "Sales Accounts", kind: "SALES" as const })),
      ledgerRefs,
    ).filter((ledger) => ledger.name !== "Sales Accounts");
    await prisma.tallyJob.create({
      data: {
        workspaceId,
        clientId: record.clientId,
        type: "PUSH_VOUCHERS",
        payload: {
          companyName: company.companyName,
          ensureCompany: company.ensureCompany,
          ledgersToCreate: ledgersToCreate.map((ledger) => describeLedger(ledger, parties)),
          vouchers: [],
          registerRowIds: rows.map((row) => row.id),
        },
      },
    });
    await prisma.registerRow.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { status: "QUEUED", error: null },
    });
    return;
  }
  const account = record.kind === "PURCHASE" ? "Purchase Accounts" : "Sales Accounts";
  const voucherKind = record.kind === "PURCHASE" ? "PURCHASE" : "SALES";
  const drafts: {
    row: (typeof rows)[number];
    draft: { id: string; voucherDate: string; voucherNumber: string; partyLedger: string; accountLedger: string; amount: string; narration: string };
    taxes: { ledger: string; amount: string }[];
    taxable: string;
    inventory: { name: string; unit: string; quantity: string; amount: string } | null;
  }[] = [];
  for (const row of rows) {
    const taxes = [
      row.cgst ? { ledger: "CGST", amount: row.cgst } : null,
      row.sgst ? { ledger: "SGST", amount: row.sgst } : null,
      row.igst ? { ledger: "IGST", amount: row.igst } : null,
    ].filter((tax): tax is { ledger: string; amount: string } => tax !== null);
    const taxTotal = taxes.reduce((sum, tax) => sum + Number(tax.amount), 0);
    const taxable = row.taxable || row.total;
    const total = row.total || (Number(taxable || "0") + taxTotal).toFixed(2);
    if (!row.invoiceDate || !row.party || !total) {
      await prisma.registerRow.update({
        where: { id: row.id },
        data: { status: "FAILED", error: "A date, party, and amount are required before Tally will accept the voucher." },
      });
      continue;
    }
    const existing = row.dedupeKey
      ? await prisma.voucherDraft.findFirst({ where: { workspaceId, dedupeKey: row.dedupeKey } })
      : null;
    if (existing && (existing.status === "PUSHED" || existing.status === "QUEUED")) {
      await prisma.registerRow.update({
        where: { id: row.id },
        data: { status: existing.status === "PUSHED" ? "PUSHED" : "QUEUED", voucherDraftId: existing.id, error: null },
      });
      continue;
    }
    const draft = existing
      ? await prisma.voucherDraft.update({ where: { id: existing.id }, data: { status: "QUEUED", error: null } })
      : await prisma.voucherDraft.create({
          data: {
            workspaceId,
            clientId: record.clientId,
            kind: voucherKind,
            voucherDate: row.invoiceDate,
            voucherNumber: row.invoiceNo || `REG-${row.id.slice(-4).toUpperCase()}`,
            partyLedger: row.party,
            accountLedger: account,
            amount: total,
            narration: [row.gstin ? `GSTIN ${row.gstin}` : "", row.hsn ? `HSN ${row.hsn}` : ""].filter(Boolean).join(". "),
            dedupeKey: row.dedupeKey || null,
            source: "EXCEL",
            gstin: row.gstin,
            taxable: row.taxable,
            cgst: row.cgst,
            sgst: row.sgst,
            igst: row.igst,
            status: "QUEUED",
            lines: {
              create: [{
                description: row.hsn ? `HSN ${row.hsn}` : account,
                hsn: row.hsn,
                quantity: row.quantity,
                amount: total,
                gstRate: "",
              }],
            },
          },
        });
    drafts.push({
      row,
      draft: {
        id: draft.id,
        voucherDate: draft.voucherDate,
        voucherNumber: draft.voucherNumber,
        partyLedger: draft.partyLedger,
        accountLedger: draft.accountLedger,
        amount: draft.amount,
        narration: draft.narration,
      },
      taxes,
      taxable,
      inventory: inventoryFor(row, taxable),
    });
    await prisma.registerRow.update({
      where: { id: row.id },
      data: { status: "QUEUED", voucherDraftId: draft.id, error: null },
    });
  }
  if (drafts.length === 0) {
    return;
  }
  const ledgersToCreate = [
    ...missingLedgers(
      drafts.map((item) => ({ partyLedger: item.row.party, accountLedger: account, kind: voucherKind })),
      ledgerRefs,
    ),
    ...["CGST", "SGST", "IGST"]
      .filter((name) => drafts.some((item) => item.taxes.some((tax) => tax.ledger === name)))
      .filter((name) => !ledgerRefs.some((ledger) => ledger.name.toLowerCase() === name.toLowerCase()))
      .map((name) => ({ name, parent: "Duties & Taxes", create: true })),
  ];
  await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId: record.clientId,
      type: "PUSH_VOUCHERS",
      payload: {
        companyName: company.companyName,
        ensureCompany: company.ensureCompany,
        voucherTypes: [voucherTypeName(voucherKind)],
        units: [...new Set(drafts.flatMap((item) => item.inventory ? [item.inventory.unit] : []))],
        stockItems: uniqueStock(drafts.flatMap((item) => item.inventory ? [{ name: item.inventory.name, unit: item.inventory.unit, hsn: item.row.hsn }] : [])),
        ledgersToCreate: ledgersToCreate.map((ledger) => describeLedger(ledger, parties)),
        registerRowIds: drafts.map((item) => item.row.id),
        vouchers: drafts.map((item) => ({
          id: item.draft.id,
          kind: voucherKind,
          date: tallyDate(item.draft.voucherDate),
          number: item.draft.voucherNumber,
          partyLedger: item.draft.partyLedger,
          accountLedger: item.draft.accountLedger,
          amount: item.draft.amount,
          taxable: item.taxable,
          taxes: item.taxes,
          narration: item.draft.narration,
          dedupeKey: item.row.dedupeKey,
          hsn: item.row.hsn,
          inventory: item.inventory,
        })),
      },
    },
  });
}

async function saveExtract(
  workspaceId: string,
  clientId: string,
  filename: string,
  source: "WHATSAPP" | "UPLOAD",
  bytes: Buffer,
  messageId?: string,
) {
  const saved = await prisma.columnMap.findMany({ where: { clientId } });
  let extracted;
  try {
    extracted = extractWorkbook(bytes, filename, rememberedFor(saved, bytes, filename));
  } catch (error) {
    throw new ChatError(error instanceof Error ? error.message : "Could not read that workbook.", 400);
  }
  const created = await prisma.registerImport.create({
    data: {
      workspaceId,
      clientId,
      messageId,
      source,
      status: "READY",
      filename,
      sheetName: extracted.sheetName,
      headerRow: extracted.headerRow,
      kind: extracted.kind as RegisterKind,
      fingerprint: extracted.fingerprint,
      mappings: extracted.mappings as unknown as Prisma.InputJsonValue,
      sources: extracted.mappings as unknown as Prisma.InputJsonValue,
      rawHeaders: extracted.headers,
      rawRows: extracted.dataRows,
      rows: { create: extracted.rows.map((row) => rowData(workspaceId, clientId, row, extracted.mappings, extracted.kind)) },
    },
    include: { rows: true },
  });
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (client) {
    const ready = created.rows.filter((row) => shouldAutoPost(client.tallyMode, row.confidence, client.tallyConfidence));
    if (ready.length > 0) {
      try {
        await pushRegister(workspaceId, created.id, ready.map((row) => row.id), { userId: "auto", role: "ADMIN" });
      } catch (error) {
        await prisma.registerRow.updateMany({
          where: { id: { in: ready.map((row) => row.id) }, status: "PENDING" },
          data: { error: error instanceof Error ? error.message : "Automatic posting did not start." },
        });
      }
    }
  }
  await prisma.columnMap.upsert({
    where: { clientId_fingerprint: { clientId, fingerprint: extracted.fingerprint } },
    create: {
      workspaceId,
      clientId,
      fingerprint: extracted.fingerprint,
      mappings: Object.fromEntries(extracted.mappings.map((item) => [item.header.trim().toLowerCase(), item.field])),
    },
    update: {},
  });
}

function rememberedFor(
  saved: { fingerprint: string; mappings: Prisma.JsonValue }[],
  bytes: Buffer,
  filename: string,
): Record<string, Field> {
  try {
    const probe = extractWorkbook(bytes, filename, {});
    const match = saved.find((item) => item.fingerprint === probe.fingerprint);
    return match ? readRemembered(match.mappings) : {};
  } catch {
    return {};
  }
}

function readRemembered(value: Prisma.JsonValue): Record<string, Field> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const fields = new Set(["invoiceNo", "date", "party", "gstin", "taxable", "cgst", "sgst", "igst", "total", "hsn", "quantity", "unit"]);
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, Field] => fields.has(entry[1] as string)),
  );
}

function readMappings(value: Prisma.JsonValue): ColumnMapping[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    if (typeof record.field !== "string" || typeof record.header !== "string" || typeof record.source !== "string") {
      return [];
    }
    return [{ field: record.field as Field, header: record.header, source: record.source as ColumnMapping["source"] }];
  });
}

function readStrings(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readGrid(value: Prisma.JsonValue): string[][] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : []));
}

function rowData(
  workspaceId: string,
  clientId: string,
  row: RegisterRecord,
  mappings: ColumnMapping[],
  kind: "SALES" | "PURCHASE" | "PARTY",
) {
  return {
    workspaceId,
    clientId,
    ...row,
    confidence: registerConfidence(mappings, row, kind),
    dedupeKey: kind === "PARTY"
      ? postingKey(["party", row.party, row.gstin])
      : postingKey([row.invoiceNo, row.invoiceDate, row.party, row.total || row.taxable]),
    status: "PENDING",
  };
}

function inventoryFor(row: { quantity: string; unit: string; hsn: string; party: string }, taxable: string) {
  if (!row.quantity) {
    return null;
  }
  return {
    name: row.hsn ? `HSN ${row.hsn}` : row.party,
    unit: row.unit || "Nos",
    quantity: row.quantity,
    amount: taxable,
  };
}

function uniqueStock(items: { name: string; unit: string; hsn: string }[]) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.name.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function sampleForFilename(filename: string): Buffer | null {
  const name = filename.toLowerCase();
  if (name.includes("purchase")) {
    return Buffer.from(purchaseRegisterCsv());
  }
  if (name.includes("party")) {
    return Buffer.from(partyListCsv());
  }
  if (name.includes("gstr") || name.includes("gst")) {
    return gstSheetWorkbook();
  }
  if (name.includes("sales") || name.includes("register")) {
    return salesRegisterWithMergedTitle();
  }
  return null;
}

function serializeImport(record: {
  id: string;
  filename: string;
  sheetName: string;
  headerRow: number;
  kind: RegisterKind;
  status: string;
  source: string;
  mappings: Prisma.JsonValue;
  rows: {
    id: string;
    invoiceNo: string;
    invoiceDate: string;
    party: string;
    gstin: string;
    taxable: string;
    cgst: string;
    sgst: string;
    igst: string;
    total: string;
    hsn: string;
    quantity: string;
    unit: string;
    confidence: number;
    status: string;
    error: string | null;
  }[];
}) {
  return {
    id: record.id,
    filename: record.filename,
    sheetName: record.sheetName,
    headerRow: record.headerRow,
    kind: record.kind,
    status: record.status,
    source: record.source,
    mappings: readMappings(record.mappings),
    rows: record.rows,
  };
}

async function visible(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  return client;
}
