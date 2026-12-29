import "server-only";

import type { Prisma, Reminder } from "@prisma/client";

import { prisma } from "@/lib/db";
import { ageBuckets, DEFAULT_REMINDER_POLICY, skipReason, type Buckets, type OpenBill, type ReminderPolicy } from "@/lib/collections/ageing";
import { indiaDate } from "@/lib/desk/nlu";
import { nameKey } from "@/lib/ledger/chart";
import { normalizePhone } from "@/lib/phone";
import { deliverTemplate, deliverText, WhatsAppApiError } from "@/lib/whatsapp/send";
import { getPartyPendingBills } from "@/server/accounting-reports";
import { ChatError } from "@/server/errors";
import { ledgerPartyBalances } from "@/server/ledger/reports";
import { loadWhatsappRuntime } from "@/server/wa-runtime";

type Policy = ReminderPolicy & { templateName: string; templateLanguage: string };

export async function collectionPolicy(clientId: string): Promise<Policy> {
  const row = await prisma.collectionPolicy.findUnique({ where: { clientId } });
  if (!row) return { ...DEFAULT_REMINDER_POLICY, templateName: "payment_reminder", templateLanguage: "en" };
  return { minDaysOverdue: row.minDaysOverdue, minAmountPaise: Number(row.minAmountPaise), cooldownDays: row.cooldownDays, templateName: row.templateName, templateLanguage: row.templateLanguage };
}

export async function saveCollectionPolicy(clientId: string, input: Partial<Policy>): Promise<Policy> {
  const current = await collectionPolicy(clientId);
  const next = { ...current, ...input };
  const data = {
    minDaysOverdue: Math.min(365, Math.max(0, Math.round(next.minDaysOverdue))),
    minAmountPaise: BigInt(Math.max(0, Math.round(next.minAmountPaise))),
    cooldownDays: Math.min(90, Math.max(1, Math.round(next.cooldownDays))),
    templateName: next.templateName.trim().slice(0, 80) || "payment_reminder",
    templateLanguage: next.templateLanguage.trim().slice(0, 10) || "en",
  };
  await prisma.collectionPolicy.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  return collectionPolicy(clientId);
}

export type CollectionRow = {
  partyId: string;
  party: string;
  phone: string;
  remindersAllowed: boolean;
  optedOut: boolean;
  bills: OpenBill[];
  buckets: Buckets;
  lastSentOn: string;
  /** Why this party will not be reminded now, or "" when it will. */
  skip: string;
};

/**
 * Who owes the business, by age of each unpaid bill, and whether each can be
 * reminded now. The total owed comes from the ledger; the bills that make it
 * up come from settling receipts against the oldest bills first.
 */
export async function collectionsOverview(clientId: string, now = new Date()): Promise<{ today: string; policy: Policy; rows: CollectionRow[]; totals: Buckets }> {
  const today = indiaDate(now);
  const policy = await collectionPolicy(clientId);
  const [balances, parties] = await Promise.all([
    ledgerPartyBalances(clientId),
    prisma.party.findMany({ where: { clientId }, select: { id: true, name: true, phone: true, remindersAllowed: true, reminderOptOutAt: true } }),
  ]);
  const partyOf = new Map(parties.map((party) => [nameKey(party.name), party]));
  const lastSent = new Map(
    (
      await prisma.reminder.groupBy({ by: ["partyId"], where: { clientId, status: "SENT" }, _max: { sentAt: true } })
    ).map((row) => [row.partyId, row._max.sentAt ? indiaDate(row._max.sentAt) : ""]),
  );
  const rows: CollectionRow[] = [];
  for (const balance of balances) {
    if (balance.paise <= 0) continue;
    const party = partyOf.get(nameKey(balance.party));
    const pending = await getPartyPendingBills(clientId, balance.party, "SALES");
    let bills: OpenBill[] = pending.pendingBills.map((bill) => ({ number: bill.voucherNumber, date: bill.voucherDate, pendingPaise: Math.round(bill.pendingAmount * 100) }));
    // The ledger is the balance of record. When the bill list does not add up
    // to it (an opening balance, a journal), the difference is shown as its
    // own line rather than left out or spread across bills.
    const listed = bills.reduce((sum, bill) => sum + bill.pendingPaise, 0);
    if (listed !== balance.paise) {
      if (listed > balance.paise) bills = trimToBalance(bills, balance.paise);
      else bills = [...bills, { number: "On account", date: bills[0]?.date ?? today, pendingPaise: balance.paise - listed }];
    }
    const buckets = ageBuckets(bills, today);
    const lastSentOn = party ? lastSent.get(party.id) ?? "" : "";
    const skip = party
      ? skipReason({ phone: party.phone, allowed: party.remindersAllowed, optedOut: Boolean(party.reminderOptOutAt), totalPaise: buckets.totalPaise, daysOverdue: buckets.daysOverdue, lastSentOn }, policy, today)
      : "Not in the party list";
    rows.push({
      partyId: party?.id ?? "",
      party: balance.party,
      phone: party?.phone ?? "",
      remindersAllowed: party?.remindersAllowed ?? false,
      optedOut: Boolean(party?.reminderOptOutAt),
      bills,
      buckets,
      lastSentOn,
      skip: skip ?? "",
    });
  }
  rows.sort((a, b) => b.buckets.daysOverdue - a.buckets.daysOverdue || b.buckets.totalPaise - a.buckets.totalPaise);
  const totals = ageBuckets(rows.flatMap((row) => row.bills), today);
  return { today, policy, rows, totals };
}

/** Keeps the newest bills whose pending amounts add up to the ledger balance. */
function trimToBalance(bills: OpenBill[], balancePaise: number): OpenBill[] {
  const out: OpenBill[] = [];
  let left = balancePaise;
  for (const bill of [...bills].sort((a, b) => b.date.localeCompare(a.date))) {
    if (left <= 0) break;
    const take = Math.min(left, bill.pendingPaise);
    out.unshift({ ...bill, pendingPaise: take });
    left -= take;
  }
  return out;
}

/** Records that a party agreed to (or no longer wants) WhatsApp reminders. Turning them on clears nothing a STOP reply set. */
export async function setPartyReminders(clientId: string, partyId: string, allowed: boolean) {
  const party = await prisma.party.findFirst({ where: { id: partyId, clientId } });
  if (!party) throw new ChatError("Party not found.", 404);
  if (allowed && party.reminderOptOutAt) throw new ChatError(party.name + " replied STOP to a reminder. Reminders stay off for them.", 409);
  if (allowed && !normalizePhone(party.phone)) throw new ChatError("Add " + party.name + "'s phone number first.", 400);
  return prisma.party.update({ where: { id: party.id }, data: { remindersAllowed: allowed } });
}

export type PreparedBatch = { id: string; seq: number; reminders: Reminder[]; skipped: { party: string; reason: string }[]; totalPaise: number };

/** Lists who would be reminded now and stores it as a batch awaiting approval. Sends nothing. */
export async function prepareBatch(workspaceId: string, clientId: string, createdBy: string, now = new Date()): Promise<PreparedBatch> {
  const overview = await collectionsOverview(clientId, now);
  const due = overview.rows.filter((row) => !row.skip && row.partyId);
  // An earlier batch nobody decided on is replaced, so two cannot both be sent.
  await prisma.reminderBatch.updateMany({ where: { clientId, status: "PENDING" }, data: { status: "CANCELLED", decidedBy: "replaced", decidedAt: now } });
  const batch = await prisma.reminderBatch.create({
    data: {
      workspaceId,
      clientId,
      createdBy,
      reminders: {
        create: due.map((row) => ({
          clientId,
          partyId: row.partyId,
          partyName: row.party,
          phone: normalizePhone(row.phone) ?? row.phone,
          amountPaise: BigInt(row.buckets.totalPaise),
          oldestBillDate: row.buckets.oldestDate,
          daysOverdue: row.buckets.daysOverdue,
          bills: row.bills as unknown as Prisma.InputJsonValue,
        })),
      },
    },
    include: { reminders: true },
  });
  return {
    id: batch.id,
    seq: batch.seq,
    reminders: batch.reminders,
    skipped: overview.rows.filter((row) => row.skip).map((row) => ({ party: row.party, reason: row.skip })),
    totalPaise: due.reduce((sum, row) => sum + row.buckets.totalPaise, 0),
  };
}

function rupees(paise: number | bigint): string {
  return (Number(paise) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export type SendResult = { seq: number; sent: number; failed: number; skipped: number };

/**
 * Sends an approved batch. Moving the batch out of PENDING is one
 * conditional update, so a double tap cannot send it twice. Each party is
 * checked again at send time: a STOP that arrived after the list was made,
 * or a payment that cleared the balance, still stops that reminder.
 */
export async function sendBatch(workspaceId: string, selector: { id?: string; seq?: number }, decidedBy: string, clientIds?: string[]): Promise<SendResult> {
  const batch = await prisma.reminderBatch.findFirst({
    where: { workspaceId, ...(selector.id ? { id: selector.id } : { seq: selector.seq ?? -1 }), ...(clientIds ? { clientId: { in: clientIds } } : {}) },
    include: { client: { select: { name: true } } },
  });
  if (!batch) throw new ChatError("That reminder list was not found.", 404);
  const policy = await collectionPolicy(batch.clientId);
  const runtime = await loadWhatsappRuntime();
  if (runtime.mode === "live") {
    // A message to someone who has not written in the last 24 hours must use
    // a template WhatsApp has approved.
    const template = await prisma.template.findFirst({ where: { workspaceId, name: policy.templateName, status: "APPROVED" } });
    if (!template) {
      throw new ChatError("Reminders need an approved WhatsApp template named \"" + policy.templateName + "\". Create it in WhatsApp Manager and add it under templates, then send again.", 409);
    }
  }
  const claimed = await prisma.reminderBatch.updateMany({ where: { id: batch.id, status: "PENDING" }, data: { status: "SENT", decidedBy, decidedAt: new Date() } });
  if (claimed.count === 0) throw new ChatError("That reminder list was already sent or cancelled.", 409);

  const overview = await collectionsOverview(batch.clientId);
  const current = new Map(overview.rows.map((row) => [row.partyId, row]));
  const reminders = await prisma.reminder.findMany({ where: { batchId: batch.id, status: "DRAFT" } });
  const result: SendResult = { seq: batch.seq, sent: 0, failed: 0, skipped: 0 };
  for (const reminder of reminders) {
    const now = current.get(reminder.partyId);
    const stillSkipped = !now ? "Nothing due any more" : now.optedOut ? "Asked not to be reminded" : !now.remindersAllowed ? "Has not agreed to WhatsApp reminders" : now.buckets.totalPaise <= 0 ? "Nothing due any more" : "";
    if (stillSkipped) {
      await prisma.reminder.update({ where: { id: reminder.id }, data: { status: "SKIPPED", skipReason: stillSkipped } });
      result.skipped += 1;
      continue;
    }
    const amount = now!.buckets.totalPaise;
    const billText = now!.bills.slice(0, 3).map((bill) => bill.number).join(", ") || "pending bills";
    try {
      const delivered = await deliverTemplate(reminder.phone, policy.templateName, policy.templateLanguage, [reminder.partyName, batch.client.name, rupees(amount), billText]);
      await prisma.reminder.update({ where: { id: reminder.id }, data: { status: "SENT", sentAt: new Date(), waMessageId: delivered.waMessageId, amountPaise: BigInt(amount) } });
      result.sent += 1;
    } catch (error) {
      const message = error instanceof WhatsAppApiError ? error.message : "The reminder could not be sent.";
      await prisma.reminder.update({ where: { id: reminder.id }, data: { status: "FAILED", error: message.slice(0, 300) } });
      result.failed += 1;
    }
  }
  return result;
}

export async function cancelBatch(workspaceId: string, selector: { id?: string; seq?: number }, decidedBy: string, clientIds?: string[]): Promise<boolean> {
  const done = await prisma.reminderBatch.updateMany({
    where: { workspaceId, status: "PENDING", ...(selector.id ? { id: selector.id } : { seq: selector.seq ?? -1 }), ...(clientIds ? { clientId: { in: clientIds } } : {}) },
    data: { status: "CANCELLED", decidedBy, decidedAt: new Date() },
  });
  return done.count > 0;
}

/**
 * A STOP from a number that has been sent a reminder turns reminders off for
 * every party with that number, in every company, and says so once.
 * Returns true when the message was handled as a stop.
 */
export async function handleReminderStop(rawPhone: string): Promise<boolean> {
  const phone = normalizePhone(rawPhone) ?? rawPhone;
  const sent = await prisma.reminder.findMany({ where: { phone, status: "SENT" }, select: { partyId: true }, distinct: ["partyId"] });
  if (sent.length === 0) return false;
  await prisma.party.updateMany({ where: { id: { in: sent.map((row) => row.partyId) } }, data: { remindersAllowed: false, reminderOptOutAt: new Date() } });
  // They wrote to us just now, so a plain reply is allowed.
  await deliverText(phone, "Theek hai. Aapko ab payment reminders nahi bheje jayenge.").catch(() => undefined);
  return true;
}
