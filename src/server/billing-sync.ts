import "server-only";

import fs from "fs";
import path from "path";

import { prisma } from "@/lib/db";

function safeFileName(id: string): string {
  return String(id).replace(/[/\\:*?"<>|]/g, "_");
}

function workspaceDataRoot(slug: string): string {
  const base = process.env.ET_DATA_DIR
    ? path.resolve(process.env.ET_DATA_DIR)
    : path.join(process.cwd(), "easy-tally", "data");
  const safe = slug.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80);
  return path.join(base, "workspaces", safe);
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

export type BillingSyncResult = {
  slug: string;
  clientsWritten: number;
  billsWritten: number;
  profileWritten: boolean;
};

/** Copy Postgres workspace clients + vouchers into Easy Tally JSON for this account. */
export async function syncWorkspaceToEasyTally(
  workspaceId: string,
  slug: string,
  opts?: { force?: boolean },
): Promise<BillingSyncResult> {
  const [workspace, clients, vouchers] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId } }),
    prisma.client.findMany({ where: { workspaceId }, orderBy: { name: "asc" } }),
    prisma.voucherDraft.findMany({
      where: { workspaceId },
      include: { client: { select: { name: true } }, lines: true },
      orderBy: [{ voucherDate: "desc" }, { createdAt: "desc" }],
    }),
  ]);

  if (!workspace) {
    throw new Error("Workspace not found");
  }

  const root = workspaceDataRoot(slug);
  const billsDir = path.join(root, "bills");
  const clientsDir = path.join(root, "clients");
  fs.mkdirSync(billsDir, { recursive: true });
  fs.mkdirSync(clientsDir, { recursive: true });

  let profileWritten = false;
  const profilePath = path.join(root, "profile.json");
  if (!fs.existsSync(profilePath)) {
    const legacyGlobal = path.join(
      process.env.ET_DATA_DIR ? path.resolve(process.env.ET_DATA_DIR) : path.join(process.cwd(), "easy-tally", "data"),
      "profile.json",
    );
    if (fs.existsSync(legacyGlobal)) {
      fs.copyFileSync(legacyGlobal, profilePath);
      profileWritten = true;
    } else {
      writeJson(profilePath, {
        businessName: workspace.name,
        address: "",
        city: "",
        pin: "",
        state: workspace.businessState || "",
        country: "India",
        gstin: "",
        pan: "",
        email: "",
        phone: workspace.customerPhone?.replace(/\D/g, "").slice(-10) || "",
        bankName: workspace.bankName || "",
        accountNumber: workspace.bankAccount || "",
        ifsc: workspace.bankIfsc || "",
        upiId: workspace.upiId || "",
      });
      profileWritten = true;
    }
  }

  let clientsWritten = 0;
  for (const c of clients) {
    const etClient = {
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email || "",
      gstin: c.gstin || "",
      address: "",
      state: c.businessState || workspace.businessState || "",
    };
    writeJson(path.join(clientsDir, `${safeFileName(c.id)}.json`), etClient);
    clientsWritten += 1;
  }

  const existingBillCount = fs.existsSync(billsDir)
    ? fs.readdirSync(billsDir).filter((f) => f.endsWith(".json")).length
    : 0;
  const shouldImportBills = opts?.force === true || (existingBillCount === 0 && vouchers.length > 0);

  let billsWritten = 0;
  if (!shouldImportBills) {
    return { slug, clientsWritten, billsWritten, profileWritten };
  }
  for (const v of vouchers) {
    const num = v.voucherNumber || v.id;
    const amount = Number(v.amount) || 0;
    const items = v.lines.map((line) => ({
      id: line.id,
      description: line.description,
      hsn: line.hsn || "",
      qty: Number(line.quantity) || 1,
      rate: Number(line.amount) || 0,
      amount: Number(line.amount) || 0,
      gstRate: 0,
    }));
    if (items.length === 0) {
      items.push({
        id: "1",
        description: v.partyLedger || v.kind,
        hsn: "",
        qty: 1,
        rate: amount,
        amount,
        gstRate: 0,
      });
    }
    const kind = v.kind;
    const billType =
      kind === "PURCHASE" ? "purchase" : kind === "CREDIT_NOTE" ? "credit-note" : kind === "DEBIT_NOTE" ? "debit-note" : "tax-invoice";
    const bill = {
      id: num,
      invoiceNumber: num,
      invoiceDate: v.voucherDate,
      status: v.status === "PUSHED" ? "paid" : "unpaid",
      type: billType,
      practiqVoucherId: v.id,
      data: {
        details: {
          clientName: v.client.name,
          partyName: v.partyLedger,
          narration: v.narration,
        },
        items,
        totals: {
          subtotal: Number(v.taxable) || amount,
          cgst: Number(v.cgst) || 0,
          sgst: Number(v.sgst) || 0,
          igst: Number(v.igst) || 0,
          grandTotal: amount,
        },
      },
    };
    writeJson(path.join(billsDir, `${safeFileName(num)}.json`), bill);
    billsWritten += 1;
  }

  return { slug, clientsWritten, billsWritten, profileWritten };
}