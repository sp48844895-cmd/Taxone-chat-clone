import "server-only";

import { prisma } from "@/lib/db";
import {
  classifyCustomerText,
  HELP_TEXT,
  UNCLEAR_TEXT,
  type LedgerEntry,
  type PartyDetails,
} from "@/lib/desk/customer-commands";
import { formatPhone } from "@/lib/phone";
import { botReply } from "@/server/bot-reply";
import { cancelOpenIntake, continueOpenIntake, sendSelfServiceReport, startEntry } from "@/server/desk-flow";

type CustomerClient = NonNullable<Awaited<ReturnType<typeof loadClient>>>;

async function loadClient(workspaceId: string, clientId: string) {
  return prisma.client.findFirst({ where: { id: clientId, workspaceId } });
}

/**
 * Text from a customer on their own account: they are entering their own books.
 * Order: help and cancel, an open entry, party and ledger commands, sales or purchase
 * entries, reports, greetings, and a clarifying question for anything else.
 */
export async function handleCustomerText(workspaceId: string, clientId: string, body: string): Promise<void> {
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  const intent = classifyCustomerText(body);
  if (intent.kind === "help") {
    await botReply(client, HELP_TEXT, false);
    return;
  }
  if (intent.kind === "cancel") {
    const cancelled = await cancelOpenIntake(client);
    await botReply(client, cancelled ? "Theek hai, chalti entry cancel kar di." : "Abhi koi entry chal nahi rahi thi.", cancelled);
    return;
  }
  const command = intent.kind === "party" || (intent.kind === "ledger" && Boolean(intent.entry.amount && intent.entry.party));
  if (!command && intent.kind !== "greeting" && (await continueOpenIntake(client, body))) {
    return;
  }
  if (intent.kind === "party") {
    await saveParty(client, intent.party);
    return;
  }
  if (intent.kind === "ledger") {
    await saveLedger(client, intent.entry, body);
    return;
  }
  if (/(report|summary|hisab|hisaab|statement|total|kitna|kitni)/i.test(body) && (await sendSelfServiceReport(client, body))) {
    return;
  }
  if (intent.kind === "greeting") {
    await botReply(client, "Namaste " + client.name + "! Entry bhejiye, ya examples ke liye help likhiye.", false);
    return;
  }
  if (await startEntry(client, body, { needAmount: true })) {
    return;
  }
  if (await sendSelfServiceReport(client, body)) {
    return;
  }
  await botReply(client, UNCLEAR_TEXT, false);
}

async function saveParty(client: CustomerClient, details: PartyDetails) {
  if (!details.name || details.name.length < 2) {
    await botReply(client, "Client/party ka naam bhi likhiye, jaise: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5", false);
    return;
  }
  const existing = await prisma.party.findFirst({
    where: { clientId: client.id, name: { equals: details.name, mode: "insensitive" } },
  });
  const lines = [
    details.gstin ? "GSTIN: " + details.gstin : "",
    details.phone ? "Phone: " + formatPhone(details.phone) : "",
    details.email ? "Email: " + details.email : "",
  ].filter(Boolean);
  if (existing) {
    await prisma.party.update({
      where: { id: existing.id },
      data: {
        gstin: details.gstin || existing.gstin,
        phone: details.phone || existing.phone,
        email: details.email || existing.email,
        state: details.gstin ? details.gstin.slice(0, 2) : existing.state,
      },
    });
    await botReply(client, ["✅ " + existing.name + " pehle se list me hai, details update kar di.", ...lines].join("\n"));
    return;
  }
  const duplicate = details.gstin || details.phone
    ? await prisma.party.findFirst({
        where: {
          clientId: client.id,
          OR: [details.gstin ? { gstin: details.gstin } : null, details.phone ? { phone: details.phone } : null].filter(
            (item): item is { gstin: string } | { phone: string } => item !== null,
          ),
        },
      })
    : null;
  await prisma.party.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      name: details.name,
      gstin: details.gstin,
      phone: details.phone,
      email: details.email,
      state: details.gstin ? details.gstin.slice(0, 2) : "",
      possibleDuplicate: Boolean(duplicate),
      duplicateOfId: duplicate?.id ?? null,
    },
  });
  const note = duplicate ? "\nDhyan dein: yahi GSTIN/phone " + duplicate.name + " par bhi hai." : "";
  await botReply(client, ["✅ Naya client save ho gaya: " + details.name, ...lines].join("\n") + note);
}

async function saveLedger(client: CustomerClient, entry: LedgerEntry, raw: string) {
  const label = entry.kind === "PAYMENT" ? "Payment" : "Receipt";
  if (!entry.amount) {
    await botReply(client, label + " ka amount kitna hai? Poora message dobara bhejiye, jaise: " + example(entry.kind), false);
    return;
  }
  if (!entry.party) {
    await botReply(client, label + " kis party " + (entry.kind === "PAYMENT" ? "ko" : "se") + " hua? Poora message dobara bhejiye, jaise: " + example(entry.kind), false);
    return;
  }
  const known = await prisma.party.findFirst({
    where: { clientId: client.id, name: { equals: entry.party, mode: "insensitive" } },
  });
  const party = known?.name ?? entry.party;
  if (!known) {
    await prisma.party.create({ data: { workspaceId: client.workspaceId, clientId: client.id, name: party } });
  }
  const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind: entry.kind } });
  const number = (entry.kind === "PAYMENT" ? "PMT-" : "RCT-") + String(count + 1).padStart(4, "0");
  const mode = entry.mode || "Cash";
  await prisma.voucherDraft.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      kind: entry.kind,
      voucherDate: entry.date,
      voucherNumber: number,
      partyLedger: party,
      accountLedger: mode,
      amount: entry.amount,
      taxable: entry.amount,
      source: "WHATSAPP",
      status: "DRAFT",
      narration: raw.slice(0, 240),
      lines: { create: [{ description: label + " " + (entry.kind === "PAYMENT" ? "to " : "from ") + party, amount: entry.amount }] },
    },
  });
  const direction = entry.kind === "PAYMENT" ? party + " ko" : party + " se";
  await botReply(
    client,
    "✅ " + label + " save ho gaya: ₹" + entry.amount + " " + direction + " (" + mode + "), " + entry.date + ". No. " + number +
      (known ? "" : "\nNayi party list me jod di: " + party),
  );
}

function example(kind: LedgerEntry["kind"]): string {
  return kind === "PAYMENT" ? "payment 5000 to Sharma Steel cash" : "receipt 3000 from Ramesh Traders upi";
}
