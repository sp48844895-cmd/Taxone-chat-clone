#!/usr/bin/env node
/** Server-side import Postgres → easy-tally/data/workspaces/{slug}/ (no TypeScript). */
import { PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";

const prisma = new PrismaClient();
const base =
  process.env.ET_DATA_DIR ? path.resolve(process.env.ET_DATA_DIR) : path.join(process.cwd(), "easy-tally", "data");

function safe(id) {
  return String(id).replace(/[/\\:*?"<>|]/g, "_");
}
function write(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, filePath);
}

async function syncWorkspace(workspaceId, slug) {
  const root = path.join(base, "workspaces", slug.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80));
  const billsDir = path.join(root, "bills");
  const clientsDir = path.join(root, "clients");
  fs.mkdirSync(billsDir, { recursive: true });
  fs.mkdirSync(clientsDir, { recursive: true });

  const [workspace, clients, vouchers] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId } }),
    prisma.client.findMany({ where: { workspaceId } }),
    prisma.voucherDraft.findMany({ where: { workspaceId }, include: { client: true, lines: true } }),
  ]);
  if (!workspace) return;

  const profilePath = path.join(root, "profile.json");
  if (!fs.existsSync(profilePath)) {
    const legacy = path.join(base, "profile.json");
    if (fs.existsSync(legacy)) fs.copyFileSync(legacy, profilePath);
    else {
      write(profilePath, {
        businessName: workspace.name,
        state: workspace.businessState || "",
        country: "India",
        phone: workspace.customerPhone || "",
        bankName: workspace.bankName || "",
        accountNumber: workspace.bankAccount || "",
        ifsc: workspace.bankIfsc || "",
        upiId: workspace.upiId || "",
      });
    }
  }

  for (const c of clients) {
    write(path.join(clientsDir, `${safe(c.id)}.json`), {
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email || "",
      gstin: c.gstin || "",
      state: c.businessState || "",
    });
  }

  const billCount = fs.existsSync(billsDir) ? fs.readdirSync(billsDir).filter((f) => f.endsWith(".json")).length : 0;
  if (billCount > 0 || vouchers.length === 0) {
    console.log(slug, { clients: clients.length, billsSkipped: true, existingBills: billCount });
    return;
  }

  for (const v of vouchers) {
    const num = v.voucherNumber || v.id;
    const amount = Number(v.amount) || 0;
    write(path.join(billsDir, `${safe(num)}.json`), {
      id: num,
      invoiceNumber: num,
      invoiceDate: v.voucherDate,
      status: v.status === "PUSHED" ? "paid" : "unpaid",
      type: "tax-invoice",
      data: {
        details: { clientName: v.client.name, partyName: v.partyLedger },
        items: v.lines.length
          ? v.lines.map((l) => ({ description: l.description, amount: Number(l.amount) || 0, qty: 1 }))
          : [{ description: v.partyLedger, amount }],
      },
    });
  }
  console.log(slug, { clients: clients.length, bills: vouchers.length });
}

const rows = await prisma.workspace.findMany({ select: { id: true, slug: true } });
for (const w of rows) await syncWorkspace(w.id, w.slug);
await prisma.$disconnect();