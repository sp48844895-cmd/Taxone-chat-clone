import "server-only";

import { prisma } from "@/lib/db";

const IST_MS = 330 * 60 * 1000;

function istDay(date: Date): string {
  return new Date(date.getTime() + IST_MS).toISOString().slice(0, 10);
}

/** Start of today and of this month in India time, as UTC instants, plus the month as YYYY-MM. */
function istBounds(now: Date) {
  const today = istDay(now);
  const startToday = new Date(new Date(today + "T00:00:00Z").getTime() - IST_MS);
  const month = today.slice(0, 7);
  const startMonth = new Date(new Date(month + "-01T00:00:00Z").getTime() - IST_MS);
  return { today, startToday, month, startMonth };
}

function sum(rows: { amount: string }[]): number {
  return Math.round(rows.reduce((total, row) => total + (Number(row.amount) || 0), 0) * 100) / 100;
}

export async function platformDashboard(now = new Date()) {
  const { startToday, startMonth, month } = istBounds(now);
  const since = new Date(startToday.getTime() - 13 * 86400000);
  const [customers, disabled, pending, messagesToday, inboundToday, entriesMonth, recentVouchers, approvals, newCustomers] = await Promise.all([
    prisma.workspace.count({ where: { customerPhone: { not: null } } }),
    prisma.workspace.count({ where: { customerPhone: { not: null }, disabledAt: { not: null } } }),
    prisma.phoneApproval.count({ where: { status: "PENDING" } }),
    prisma.message.count({ where: { createdAt: { gte: startToday } } }),
    prisma.message.count({ where: { createdAt: { gte: startToday }, direction: "INBOUND" } }),
    prisma.voucherDraft.count({ where: { createdAt: { gte: startMonth } } }),
    prisma.voucherDraft.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
    prisma.phoneApproval.findMany({ orderBy: { updatedAt: "desc" }, take: 6, select: { phone: true, profileName: true, status: true, updatedAt: true } }),
    prisma.workspace.findMany({ where: { customerPhone: { not: null } }, orderBy: { createdAt: "desc" }, take: 6, select: { name: true, createdAt: true, disabledAt: true } }),
  ]);
  const days: { day: string; count: number }[] = [];
  for (let index = 13; index >= 0; index -= 1) {
    days.push({ day: istDay(new Date(startToday.getTime() - index * 86400000 + 3600000)), count: 0 });
  }
  for (const row of recentVouchers) {
    const slot = days.find((item) => item.day === istDay(row.createdAt));
    if (slot) slot.count += 1;
  }
  const activity = [
    ...approvals.map((row) => ({
      kind: row.status === "PENDING" ? "held" : row.status === "BLOCKED" ? "blocked" : "approved",
      title:
        row.status === "PENDING"
          ? "New WhatsApp number held: +" + row.phone
          : row.status === "BLOCKED"
            ? "Number rejected: +" + row.phone
            : "Number approved: +" + row.phone,
      detail: row.profileName || "",
      at: row.updatedAt.toISOString(),
    })),
    ...newCustomers.map((row) => ({
      kind: row.disabledAt ? "disabled" : "customer",
      title: (row.disabledAt ? "Disabled account " : "Customer account created: ") + row.name,
      detail: "",
      at: (row.disabledAt ?? row.createdAt).toISOString(),
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 8);
  return { month, customers, active: customers - disabled, disabled, pending, messagesToday, inboundToday, entriesMonth, days, activity };
}

export async function workspaceDashboard(workspaceId: string, now = new Date()) {
  const { month } = istBounds(now);
  const from = month + "-01";
  const to = month + "-31";
  const [monthRows, recent, parties, openEntries] = await Promise.all([
    prisma.voucherDraft.findMany({ where: { workspaceId, voucherDate: { gte: from, lte: to } }, select: { kind: true, amount: true } }),
    prisma.voucherDraft.findMany({
      where: { workspaceId },
      orderBy: [{ voucherDate: "desc" }, { createdAt: "desc" }],
      take: 8,
      select: { id: true, voucherDate: true, kind: true, partyLedger: true, amount: true, status: true, voucherNumber: true },
    }),
    prisma.party.count({ where: { workspaceId } }),
    prisma.intake.count({ where: { workspaceId, status: { in: ["ASKING", "CONFIRM"] }, expiresAt: { gt: now } } }),
  ]);
  const of = (kind: string) => monthRows.filter((row) => row.kind === kind);
  return {
    month,
    sales: { total: sum(of("SALES")), count: of("SALES").length },
    purchases: { total: sum(of("PURCHASE")), count: of("PURCHASE").length },
    receipts: { total: sum(of("RECEIPT")), count: of("RECEIPT").length },
    payments: { total: sum(of("PAYMENT")), count: of("PAYMENT").length },
    parties,
    openEntries,
    botNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || "",
    recent,
  };
}
