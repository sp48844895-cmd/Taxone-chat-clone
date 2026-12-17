import "server-only";

import { aiUsageContext, withAiUsageContext } from "@/lib/ai-usage/record";
import "@/server/ai-usage-store";

import { prisma } from "@/lib/db";
import { HELP_TEXT, type LedgerEntry, type PartyDetails } from "@/lib/desk/customer-commands";
import { emptyDraft, type IntakeDraft } from "@/lib/desk/fields";
import {
  applyExtraction,
  confirmationText,
  defaultMode,
  emptyEntryDraft,
  looksLikeReportRequest,
  nextQuestion,
  parseAmount,
  partyChoiceText,
  partyLookupKey,
  readEntryDraft,
  receivedNow,
  totals,
  type EntryDraft,
  type Extraction,
} from "@/lib/desk/nlu";
import { understandMessage } from "@/lib/desk/nlu-ai";
import { matchParty, partyUpdates, pickParty, wantsOverwrite, type PartyRecord } from "@/lib/desk/party-match";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { botReply } from "@/server/bot-reply";
import { cancelOpenIntake, continueOpenIntake, postIntake, sendSelfServiceReport } from "@/server/desk-flow";
import { answerBooksQuestion, handlePdfRequest, isPdfRequest } from "@/server/books-question";
import { handleBatchText, isBatchIntake } from "@/server/media-flow";
import { MONEY_HELP } from "@/lib/money/report";
import { handleMoneyIntake, handleMoneyText, isMoneyIntake, startMoneyFromCasual, startMoneyFromUnderstanding } from "@/server/money";
import { readCasualMessage } from "@/lib/money/ai";
import { aiEnabled, aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { allCategories } from "@/lib/money/categories";
import { STOCK_HELP } from "@/lib/stock/report";
import { handleStockIntake, handleStockText, isStockIntake, startItemFromAi } from "@/server/stock";
import { handleTallyText } from "@/server/tally-bot";

type CustomerClient = NonNullable<Awaited<ReturnType<typeof loadClient>>>;

const INTAKE_MS = 2 * 60 * 60 * 1000;
const ENTRY_INTENTS = new Set(["sale", "purchase", "payment", "receipt", "clarify_reply"]);

/** Asked back when the bot cannot tell what entry the customer wants: nothing is saved and no report is sent. */
function unsureText(body: string): string {
  const said = body.trim().replace(/\s+/g, " ");
  return [
    "Maaf kijiye, samajh nahi aaya ki kaunsi entry karni hai, isliye kuch save nahi kiya.",
    said ? "Aapne likha: \"" + (said.length > 120 ? said.slice(0, 117) + "..." : said) + "\"" : "",
    "",
    "Kya karna hai? Isi tarah likh kar bhejiye:",
    "• Sale (bikri): Ramesh ko 5000 ka maal becha",
    "• Bill + advance: 2 lakh ka bill Ramesh, 1 lakh mila",
    "• Purchase (kharid): Suresh se 10000 ka maal kharida",
    "• Payment mila: Ramesh se 2000 payment mila",
    "• Payment diya: Suresh ko 3000 payment diya",
    "• Kharcha: petrol 500 · Income: commission 2000 mila",
    "• Stock item: item add Cement 250 rs 1200 bag",
    "• Dekhna ho: 11 dec ki entries · 1-15 dec ka hisab · details of Ramesh",
    "Saare tarike: help",
  ].filter((line, index) => index !== 1 || line).join("\n");
}

async function loadClient(workspaceId: string, clientId: string) {
  return prisma.client.findFirst({ where: { id: clientId, workspaceId } });
}

async function openIntake(clientId: string) {
  return prisma.intake.findFirst({
    where: { clientId, status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
}

async function recentHistory(client: CustomerClient) {
  const rows = await prisma.message.findMany({
    where: { clientId: client.id, type: "TEXT" },
    orderBy: { createdAt: "desc" },
    take: 7,
    select: { direction: true, body: true },
  });
  // The newest row is the message being handled; the model gets it separately.
  return rows
    .slice(1)
    .reverse()
    .map((row) => ({ from: row.direction === "INBOUND" ? ("customer" as const) : ("bot" as const), text: row.body }));
}

/**
 * Text from a customer on their own account. The message and the pending entry go to the
 * extractor (AI when AI_MODE=live and a key is set, rules otherwise). Entries always end in a
 * summary and are saved only on "haan".
 */
export async function handleCustomerText(workspaceId: string, clientId: string, body: string): Promise<void> {
  if (!aiUsageContext()) return withAiUsageContext({ workspaceId, clientId }, () => handleCustomerText(workspaceId, clientId, body));
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  let intake = await openIntake(client.id);
  if (intake && isStockIntake(intake.parsed)) {
    const outcome = await handleStockIntake(client, intake, body);
    if (outcome !== "unrelated") {
      return;
    }
    // A new command: the stock draft was dropped, handle the message as new.
    intake = null;
  }
  const draft = intake ? readEntryDraft(intake.parsed) : null;
  if (intake && isBatchIntake(intake.parsed)) {
    await handleBatchText(client, intake, body);
    return;
  }
  if (intake && isMoneyIntake(intake.parsed)) {
    await handleMoneyIntake(client, intake, body);
    return;
  }
  if (intake && !draft) {
    // An entry started before this change: let the old question flow finish it.
    if (/^\s*(cancel|ruko|stop)\s*$/i.test(body)) {
      await cancelOpenIntake(client);
      await botReply(client, "Theek hai, chalti entry cancel kar di.", true);
      return;
    }
    if (await continueOpenIntake(client, body)) {
      return;
    }
  }
  if (intake && draft?.asking === "partyChoice") {
    const picked = pickParty(body, draft.partyChoices);
    if (picked) {
      const chosen = draft.partyChoices.find((choice) => choice.id === picked);
      const next: EntryDraft = chosen
        ? { ...draft, partyId: chosen.id, party: chosen.name, partyStatus: "existing", partyChoices: [] }
        : { ...draft, partyId: "", partyStatus: "new", partyChoices: [] };
      next.partyFor = partyLookupKey(next);
      await ask(client, intake.id, next);
      return;
    }
  }
  if (!draft && isPdfRequest(body)) {
    await handlePdfRequest(client, body);
    return;
  }
  if (!draft && (await handleTallyText(client, body))) {
    return;
  }
  if (!draft && (await handleStockText(client, body))) {
    return;
  }
  // "Details of XYZ Enterprises", "Ramesh ka hisab", "11 dec ki entries": books questions go before the
  // income / expense reader, which would otherwise answer "hisab" with an income-expense summary.
  if (!draft && (await answerBooksQuestion(client, body, { early: true }))) {
    return;
  }
  if (!draft && (await handleMoneyText(client, body))) {
    return;
  }
  const now = new Date();
  const understood = await understandMessage(body, { draft, history: await recentHistory(client), now });
  if (understood.error) {
    console.warn("[nlu] fell back to rules:", understood.error);
  }
  let extraction = understood.extraction;
  // "Ramesh ka 5000 baki hai" carries an amount and asks for nothing: it is an entry whose type must be asked,
  // never an outstanding report.
  if (extraction.intent === "report" && !looksLikeReportRequest(body) && !/\?|\b(dikhao|dikhaiye|batao|bataiye|bhejo|bhejiye|show|send|list)\b/i.test(body)) {
    const amount = extraction.amount ?? parseAmount(body);
    if (amount) {
      extraction = { ...extraction, intent: "unknown", report_kind: null, amount };
    }
  }
  const intent = extraction.intent;

  if (intent === "help") {
    await botReply(client, HELP_TEXT + "\n\n" + MONEY_HELP + "\n\n" + STOCK_HELP, false);
    return;
  }
  if ((intent === "income" || intent === "expense") && !draft) {
    await startMoneyFromUnderstanding(client, body, extraction, now);
    return;
  }
  if (intent === "cancel") {
    const cancelled = await cancelOpenIntake(client);
    await botReply(client, cancelled ? "Theek hai, chalti entry cancel kar di. Kuch save nahi hua." : "Abhi koi entry chal nahi rahi thi.", cancelled);
    return;
  }
  if (intent === "add_client") {
    await saveParty(
      client,
      {
        name: extraction.party ?? "",
        gstin: (extraction.gstin ?? "").toUpperCase(),
        phone: normalizePhone(extraction.phone ?? "") ?? "",
        email: extraction.email ?? "",
      },
      wantsOverwrite(body),
    );
    return;
  }
  if (!draft) {
    if (await answerBooksQuestion(client, body)) {
      return;
    }
  }
  if (intent === "report") {
    await sendReport(client, body, extraction);
    return;
  }
  if (draft && intake) {
    if (intent === "confirm") {
      if (intake.status === "CONFIRM" && !nextQuestion(draft)) {
        await saveEntry(client, intake.id, draft);
        return;
      }
      await ask(client, intake.id, draft);
      return;
    }
    if (intent === "deny") {
      await botReply(client, "Theek hai, save nahi kiya. Kya badalna hai likh dijiye (jaise: amount 1 lac, date 10-12-2026, purchase hai), ya cancel likhiye.", false);
      return;
    }
    if (ENTRY_INTENTS.has(intent) || hasEntryFields(extraction)) {
      await ask(client, intake.id, applyExtraction(draft, extraction, now));
      return;
    }
    if (intent === "greeting") {
      await ask(client, intake.id, draft);
      return;
    }
    const question = nextQuestion(draft);
    await botReply(client, "Samjha nahi. " + (question ? question.text : confirmationText(draft, { ownGstin: client.gstin ?? "" })) + "\n(Entry chhodni ho to cancel likhiye.)", false);
    return;
  }
  if (intent === "greeting" || intent === "confirm") {
    await botReply(client, "Namaste " + client.name + "! Seedha likh dijiye, jaise: chai 50 · maal becha 2000 · item add Cement 250 rs 1200 bag. Examples ke liye help.", false);
    return;
  }
  if ((ENTRY_INTENTS.has(intent) && intent !== "clarify_reply") || (hasEntryFields(extraction) && extraction.amount)) {
    const next = applyExtraction(emptyEntryDraft(body.slice(0, 500)), extraction, now);
    const created = await prisma.intake.create({
      data: { workspaceId: client.workspaceId, clientId: client.id, raw: body, parsed: next, status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    await ask(client, created.id, next);
    return;
  }
  const settings = aiSettingsFromEnv();
  if (!draft && aiEnabled(settings) && /\d/.test(body)) {
    const custom = await prisma.moneyCategory.findMany({ where: { clientId: client.id }, select: { type: true, name: true } });
    const lists = { INCOME: allCategories("INCOME", custom as { type: "INCOME" | "EXPENSE"; name: string }[]), EXPENSE: allCategories("EXPENSE", custom as { type: "INCOME" | "EXPENSE"; name: string }[]) };
    const casual = await readCasualMessage(body, lists, settings, globalThis.fetch as unknown as FetchLike, now);
    if (casual && (casual.intent === "income" || casual.intent === "expense") && (await startMoneyFromCasual(client, body, casual, now))) return;
    if (casual?.intent === "add_item" && casual.itemName) {
      await startItemFromAi(client, { name: casual.itemName, unit: casual.unit, salePrice: casual.salePrice, opening: casual.opening, packUnit: casual.packUnit, packSize: casual.packSize, ratePer: casual.ratePer, openUnit: casual.openUnit }, body);
      return;
    }
  }
  await botReply(client, unsureText(body), false);
}

function hasEntryFields(extraction: Extraction): boolean {
  return Boolean(extraction.amount || extraction.party || extraction.gst_rate != null || extraction.amount_includes_gst != null || extraction.date || extraction.payment_mode || extraction.invoice_no);
}

/** Asks the next missing thing, finds the customer's existing party, or shows the summary and waits for haan. */
async function ask(client: CustomerClient, intakeId: string, draft: EntryDraft, preface = "") {
  let question = nextQuestion(draft);
  const next: EntryDraft = { ...draft, asking: question?.field ?? "" };
  if (!question && next.party && next.partyFor !== partyLookupKey(next)) {
    const found = matchParty(await listParties(client), { name: next.party, gstin: next.gstin, phone: next.phone });
    next.partyFor = partyLookupKey(next);
    next.partyChoices = [];
    if (found.kind === "existing") {
      next.partyId = found.party.id;
      next.partyStatus = "existing";
      // The party name stays as the customer typed it.
      next.gstin = next.gstin || found.party.gstin;
      next.partyFor = partyLookupKey(next);
    } else if (found.kind === "choose") {
      next.partyId = "";
      next.partyStatus = "";
      next.partyChoices = found.parties.map((party) => ({ id: party.id, name: party.name }));
      next.asking = "partyChoice";
      question = { field: "partyChoice", text: partyChoiceText(next) };
    } else {
      next.partyId = "";
      next.partyStatus = "new";
    }
  }
  await prisma.intake.update({
    where: { id: intakeId },
    data: { parsed: next, status: question ? "ASKING" : "CONFIRM", missingField: question?.field ?? "", expiresAt: new Date(Date.now() + INTAKE_MS) },
  });
  const text = question ? question.text : confirmationText(next, { ownGstin: client.gstin ?? "" });
  await botReply(client, (preface ? preface + "\n\n" : "") + text, false);
}

/** Starts an entry that was read from a photo, PDF or sheet: asks what is missing, else shows the summary. */
export async function startDraftEntry(workspaceId: string, clientId: string, draft: EntryDraft, preface: string): Promise<void> {
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  await prisma.intake.updateMany({ where: { clientId: client.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
  const created = await prisma.intake.create({
    data: { workspaceId: client.workspaceId, clientId: client.id, raw: draft.raw.slice(0, 500), parsed: draft, status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) },
  });
  await ask(client, created.id, draft, preface);
}

async function listParties(client: CustomerClient): Promise<PartyRecord[]> {
  return prisma.party.findMany({
    where: { clientId: client.id },
    select: { id: true, name: true, gstin: true, phone: true, email: true },
    orderBy: { createdAt: "asc" },
  });
}

/** The party the entry belongs to: the matched one (filling in missing details) or a new one. Returns its name. */
async function ensureParty(client: CustomerClient, draft: EntryDraft): Promise<string> {
  const parties = await listParties(client);
  const chosen = draft.partyId ? parties.find((party) => party.id === draft.partyId) : undefined;
  const found = chosen ? { kind: "existing" as const, party: chosen } : matchParty(parties, { name: draft.party, gstin: draft.gstin, phone: draft.phone });
  const gstin = draft.gstin === "UNREGISTERED" ? "" : draft.gstin;
  if (found.kind === "existing") {
    const updates = partyUpdates(found.party, { gstin, phone: draft.phone });
    if (Object.keys(updates).length) {
      await prisma.party.update({ where: { id: found.party.id }, data: updates });
    }
    return draft.party || found.party.name;
  }
  await prisma.party.create({
    data: { workspaceId: client.workspaceId, clientId: client.id, name: draft.party, gstin, phone: draft.phone, state: gstin ? gstin.slice(0, 2) : "" },
  });
  return draft.party;
}

async function saveEntry(client: CustomerClient, intakeId: string, draft: EntryDraft) {
  const mode = draft.mode || defaultMode(draft.kind);
  const party = await ensureParty(client, draft);
  if (draft.kind === "payment" || draft.kind === "receipt") {
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
    await saveLedger(
      client,
      { kind: draft.kind === "payment" ? "PAYMENT" : "RECEIPT", party, amount: totals(draft).total.toFixed(2), mode: mode === "Credit" ? "" : mode, date: draft.date },
      draft.raw || "WhatsApp entry",
    );
    return;
  }
  const kind = draft.kind === "purchase" ? "PURCHASE" : "SALES";
  const t = totals(draft);
  const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind } });
  const legacy: IntakeDraft = {
    ...emptyDraft(),
    party,
    gstin: draft.gstin || "UNREGISTERED",
    partyKnown: true,
    date: draft.date,
    amount: t.total.toFixed(2),
    gstRate: String(draft.gstRate ?? 0),
    invoiceNo: draft.invoiceNo || (kind === "PURCHASE" ? "PUR-" : "SAL-") + String(count + 1).padStart(4, "0"),
    kind,
    payment: mode,
  };
  const paidNow = receivedNow(draft);
  await postIntake(client, intakeId, legacy, { taxable: t.taxable.toFixed(2), tax: t.gst.toFixed(2) }, {
    items: draft.items,
    raw: draft.raw,
    settle: paidNow > 0 ? { amount: paidNow, mode: draft.mode === "Bank" ? "Bank" : "Cash" } : undefined,
  });
}

async function sendReport(client: CustomerClient, body: string, extraction: Extraction) {
  if (await sendSelfServiceReport(client, body)) {
    return;
  }
  if (extraction.report_kind && (await sendSelfServiceReport(client, extraction.report_kind + " " + body))) {
    return;
  }
  await botReply(client, "Kaunsi report chahiye? sales, purchase, outstanding, bank ya gst (jaise: sales report nov)", false);
}

/** "client add ...": adds a party, or fills in details on the matching existing one. */
async function saveParty(client: CustomerClient, details: PartyDetails, overwrite = false) {
  if (!details.name || details.name.length < 2) {
    await botReply(client, "Client/party ka naam bhi likhiye, jaise: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5", false);
    return;
  }
  const lines = [
    details.gstin ? "GSTIN: " + details.gstin : "",
    details.phone ? "Phone: " + formatPhone(details.phone) : "",
    details.email ? "Email: " + details.email : "",
  ].filter(Boolean);
  const found = matchParty(await listParties(client), { name: details.name, gstin: details.gstin, phone: details.phone });
  if (found.kind === "choose") {
    await botReply(client, ["Is naam se milte-julte party pehle se hain:", ...found.parties.map((party, index) => index + 1 + ". " + party.name), "Poora sahi naam ya GSTIN ke saath dobara bhejiye."].join("\n"), false);
    return;
  }
  if (found.kind === "existing") {
    const updates = partyUpdates(found.party, details, overwrite);
    if (Object.keys(updates).length) {
      await prisma.party.update({ where: { id: found.party.id }, data: updates });
    }
    const kept = !overwrite && (["gstin", "phone", "email"] as const).some((field) => details[field] && found.party[field] && found.party[field] !== details[field]);
    await botReply(
      client,
      ["✅ " + found.party.name + " pehle se list me hai (existing party). " + (Object.keys(updates).length ? "Nayi details jod di." : "Koi nayi detail nahi thi."), ...lines].join("\n") +
        (kept ? "\nPurani details nahi badli. Badalni ho to 'update' likh ke bhejiye." : ""),
    );
    return;
  }
  await prisma.party.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      name: details.name,
      gstin: details.gstin,
      phone: details.phone,
      email: details.email,
      state: details.gstin ? details.gstin.slice(0, 2) : "",
    },
  });
  await botReply(client, ["✅ Naya client save ho gaya (new party): " + details.name, ...lines].join("\n"));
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
  const party = entry.party;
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
