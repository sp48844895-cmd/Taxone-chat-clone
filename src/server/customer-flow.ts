import { buildWorkspaceAiContext } from "@/server/ai-context";
import { recordTrainingExample } from "@/server/ai-training";
import "server-only";

import { aiUsageContext, withAiUsageContext } from "@/lib/ai-usage/record";
import "@/server/ai-usage-store";

import { prisma } from "@/lib/db";
import { allocateBillsFifo, buildDoubleEntry, explainVoucherInPlainHindi, formatDoubleEntryLines, validateVoucherInvariants } from "@/lib/accounting/engine";
import { matchExactControlCommand } from "@/lib/ai/router";
import { runFixedBusinessMetric, type FixedMetricName } from "@/server/metrics";
import { checkWorkspaceWriteGuard, createReversalVoucher, DRAFT_TTL_MS, learnPartyDefault, loadPartyDefault, logMisparse } from "@/server/phase3-trust";
import { validatePartyGstin } from "@/lib/accounting/states";
import {
  buildPaymentReminderText,
  computeCashAndBankBalances,
  generateAccountingReport,
  getPartyPendingBills,
  recordAuditLog,
  type AccountingReportKind,
} from "@/server/accounting-reports";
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
import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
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
import { readStockCommand } from "@/lib/stock/parse";
import {
  applyPendingEdit,
  isCashParty,
  isNewTransactionMessage,
  isReportMessage,
  isSkipCommand,
  isStockAddMessage,
  readPendingEdit,
} from "@/lib/desk/items";

type CustomerClient = NonNullable<Awaited<ReturnType<typeof loadClient>>>;

const INTAKE_MS = DRAFT_TTL_MS;
const ENTRY_INTENTS = new Set(["sale", "purchase", "payment", "receipt", "contra", "credit_note", "debit_note", "journal", "clarify_reply"]);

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
type CancelConfirmDraft = { cancelLastEntry: true; voucherId: string; voucherNumber: string; kind: string; party: string; amount: string; date: string };
function readCancelConfirm(value: unknown): CancelConfirmDraft | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<CancelConfirmDraft>;
  return v.cancelLastEntry === true && v.voucherId ? (v as CancelConfirmDraft) : null;
}

export async function handleCustomerText(workspaceId: string, clientId: string, body: string, waMessageId?: string): Promise<void> {
  if (!aiUsageContext()) return withAiUsageContext({ workspaceId, clientId }, () => handleCustomerText(workspaceId, clientId, body, waMessageId));
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  let intake = await openIntake(client.id);

  const cancelConfirm = intake ? readCancelConfirm(intake.parsed) : null;
  if (intake && cancelConfirm) {
    const trimmed = body.trim().toLowerCase();
    if (!isNegativeCancel(body) && (/^(haan|han|ha|yes|y|ok|okay|confirm|kar do|theek|thik)[s.!]*$/i.test(trimmed) || isAffirmativeConfirm(body))) {
      const guard = await checkWorkspaceWriteGuard(client.workspaceId, cancelConfirm.date);
      if (!guard.allowed) {
        await botReply(client, guard.reason || "Entry reverse nahi hui, kuch nahi badla.", false);
        return;
      }
      const rev = await createReversalVoucher({
        workspaceId: client.workspaceId,
        clientId: client.id,
        originalVoucherId: cancelConfirm.voucherId,
        waMessageId: waMessageId ?? null,
        reason: "User undo: " + cancelConfirm.voucherNumber,
      });
      await prisma.stockMovement.deleteMany({ where: { voucherId: cancelConfirm.voucherId } });
      await prisma.intake.update({ where: { id: intake.id }, data: { status: "POSTED" } });
      await recordAuditLog({
        workspaceId: client.workspaceId,
        clientId: client.id,
        actor: client.name || client.phone,
        action: "REVERSAL_VOUCHER",
        voucherId: rev?.reversalId ?? cancelConfirm.voucherId,
        voucherNumber: rev?.reversalNumber ?? cancelConfirm.voucherNumber,
        waMessageId: waMessageId ?? null,
        rawMessage: body,
        payload: { ...cancelConfirm, reversalId: rev?.reversalId, reversalNumber: rev?.reversalNumber },
      });
      await botReply(client, "Entry reverse ho gayi (" + (rev?.reversalNumber || cancelConfirm.voucherNumber) + "): " + cancelConfirm.kind + " " + cancelConfirm.voucherNumber + " (" + cancelConfirm.party + ", Rs " + cancelConfirm.amount + "). Purani entry audit ke liye safe hai aur reversal entry save ho gayi.");
      return;
    }
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, entry cancel nahi ki. Sab pehle jaisa safe hai.", false);
    return;
  }
  if (intake && isStockIntake(intake.parsed)) {
    const outcome = await handleStockIntake(client, intake, body);
    if (outcome !== "unrelated") {
      return;
    }
    // A new command: the stock draft was dropped, handle the message as new.
    intake = null;
  }
  let draft = intake ? readEntryDraft(intake.parsed) : null;
  const controlCmd = matchExactControlCommand(body);
  if (intake && draft && controlCmd?.kind === "kyun") {
    const t = totals(draft);
    const modeLower: "cash" | "bank" | "credit" =
      draft.mode === "Bank" ? "bank" : draft.mode === "Cash" ? "cash" : "credit";
    try {
      const kindMap: Record<string, "RECEIPT" | "PAYMENT" | "CONTRA" | "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE"> = {
        receipt: "RECEIPT", payment: "PAYMENT", contra: "CONTRA", sale: "SALES", purchase: "PURCHASE", credit_note: "CREDIT_NOTE", debit_note: "DEBIT_NOTE",
      };
      const mapped = kindMap[draft.kind];
      if (mapped && t.total > 0) {
        const de = mapped === "CONTRA"
          ? buildDoubleEntry({ kind: "CONTRA", fromAccount: draft.fromAccount || "Cash", toAccount: draft.toAccount || "Bank Account", amount: t.total })
          : mapped === "RECEIPT"
            ? buildDoubleEntry({ kind: "RECEIPT", party: draft.party || "Party", amount: t.total, mode: modeLower === "bank" ? "bank" : "cash", bankName: draft.bankName || undefined })
            : mapped === "PAYMENT"
              ? buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: draft.party || "Party", isExpense: false, amount: t.total, mode: modeLower === "bank" ? "bank" : "cash", bankName: draft.bankName || undefined })
              : mapped === "CREDIT_NOTE" || mapped === "DEBIT_NOTE"
                ? buildDoubleEntry({ kind: mapped, party: draft.party || "Party", amount: t.taxable || t.total, gstRate: draft.gstRate ?? 0, inclusive: false, businessState: client.gstin || client.businessState || "", partyState: draft.gstin || draft.partyState || "" })
                : buildDoubleEntry({ kind: mapped, party: draft.party || "Party", amount: t.taxable || t.total, gstRate: draft.gstRate ?? 0, inclusive: false, mode: modeLower, bankName: draft.bankName || undefined, businessState: client.gstin || client.businessState || "", partyState: draft.gstin || draft.partyState || "" });
        const why = explainVoucherInPlainHindi({ result: de, party: draft.party, mode: modeLower, bankName: draft.bankName || undefined });
        await botReply(client, "💡 Kyun (Simple hisaab):\n" + why + "\n\nSave karne ke liye 'haan' likhein, ya 'nahi'.", false);
        return;
      }
    } catch {}
    await botReply(client, "Ye entry save hone par party ka ledger aur Cash/Bank balance update hoga. Save karne ke liye 'haan' likhein, ya 'nahi'.", false);
    return;
  }
  if (intake && draft && isSkipCommand(body)) {
    await logMisparse({ workspaceId: client.workspaceId, clientId: client.id, rawMessage: draft.raw || body, parsedIntent: draft.kind, parsedDraft: draft, correctionReason: "user_skip", correctionText: body, waMessageId: waMessageId ?? null });
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, ye entry chhod di (skip). Kuch save nahi hua. Ab naya message bhej sakte hain, jaise: add stock cement · cash balance · Ramesh se 5000 mila.", false);
    return;
  }
  if (intake && draft) {
    // Labelled corrections: "party Ramesh", "supplier X", "item cement", "mode cash", "gstin ...".
    const edit = readPendingEdit(body);
    if (edit) {
      await logMisparse({ workspaceId: client.workspaceId, clientId: client.id, rawMessage: draft.raw || body, parsedIntent: draft.kind, parsedDraft: draft, correctionReason: "user_edit", correctionText: body, waMessageId: waMessageId ?? null });
      await ask(client, intake.id, applyPendingEdit(draft, edit), "✏️ Badal diya.");
      return;
    }
    // A new topic while an entry is pending: drop the old entry and handle the new message as new.
    const stockRows = isStockAddMessage(body) || /^\s*(stock|item)\b/i.test(body)
      ? await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { id: true, name: true, aliases: true, unit: true }, take: 5000 })
      : [];
    const stockCommand = stockRows.length || isStockAddMessage(body) || /^\s*(stock|item)\b/i.test(body) ? readStockCommand(body, stockRows, new Date()) : null;
    const stockAdd = Boolean(stockCommand && stockCommand.kind === "add_item" && isStockAddMessage(body));
    const otherStock = Boolean(stockCommand && stockCommand.kind !== "add_item" && /^\s*(stock|items|inventory)\b/i.test(body));
    const report = isReportMessage(body);
    const fresh = isNewTransactionMessage(body) && !/^(haan|nahi)\b/i.test(body.trim()) && !/\b(advance|adv|received|recd|mila tha|de diya tha)\b/i.test(body) && draft.asking !== "received";
    if (stockAdd || otherStock || report || fresh) {
      await logMisparse({ workspaceId: client.workspaceId, clientId: client.id, rawMessage: draft.raw || body, parsedIntent: draft.kind, parsedDraft: draft, correctionReason: "draft_switch", correctionText: body, waMessageId: waMessageId ?? null });
      await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
      if (stockAdd || otherStock) {
        await handleStockText(client, body);
        return;
      }
      intake = null;
      draft = null;
    }
  }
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
  if (!draft) {
    const low = body.trim().toLowerCase();
    let metricKind: FixedMetricName | null = null;
    if (/\b(books?\s*health|munim\s*(ki\s*)?jaanch|health\s*check)\b/i.test(low)) metricKind = "books_health_check";
    else if (/\b(ageing|aging|overdue\s*buckets?)\b/i.test(low)) metricKind = "outstanding_ageing";
    else if (/\b(cash\s*flow\s*forecast|15\s*day\s*cash)\b/i.test(low)) metricKind = "cash_flow_forecast";
    else if (/\b(item\s*margin|margin\s*summary|profit\s*margin\s*by\s*item)\b/i.test(low)) metricKind = "item_margin_summary";
    else if (/\b(top\s*items|best\s*selling)\b/i.test(low)) metricKind = "top_items";
    if (metricKind) {
      const out = await runFixedBusinessMetric({ workspaceId: client.workspaceId, clientId: client.id, metric: metricKind });
      await botReply(client, out.summaryText, false);
      return;
    }
  }
  if (!draft && isPdfRequest(body)) {
    await handlePdfRequest(client, body);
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
  const [partyRows, itemRows] = await Promise.all([
    prisma.party.findMany({ where: { clientId: client.id }, select: { name: true }, orderBy: { createdAt: "desc" }, take: 40 }),
    prisma.stockItem.findMany({ where: { clientId: client.id }, select: { name: true }, orderBy: { createdAt: "desc" }, take: 40 }),
  ]);
  const wsCtx = await buildWorkspaceAiContext(client.id, client.workspaceId, body, { includeHistory: false });
  const understood = await understandMessage(body, {
    draft,
    history: await recentHistory(client),
    now,
    userRole: "owner",
    businessState: client.businessState || client.gstin || "",
    knownParties: partyRows.map((p) => p.name),
    knownItems: itemRows.map((i) => i.name),
    knownItemDetails: wsCtx.stockItems,
    knownUnits: wsCtx.units,
    ragSnippets: wsCtx.ragSnippets,
  });
  const knownItems = itemRows.map((i) => i.name);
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
    if (draft && intake) await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, HELP_TEXT + "\n\n" + MONEY_HELP + "\n\n" + STOCK_HELP, false);
    return;
  }
  if ((intent === "income" || intent === "expense") && !draft) {
    await startMoneyFromUnderstanding(client, body, extraction, now);
    return;
  }
  if (intent === "cancel_last_entry") {
    const last = await prisma.voucherDraft.findFirst({
      where: { clientId: client.id, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
    });
    if (!last) {
      await botReply(client, "Cancel karne ke liye koi active voucher nahi mila.", false);
      return;
    }
    await prisma.intake.updateMany({ where: { clientId: client.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
    await prisma.intake.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: client.id,
        raw: body,
        parsed: {
          cancelLastEntry: true,
          voucherId: last.id,
          voucherNumber: last.voucherNumber,
          kind: last.kind,
          party: last.partyLedger,
          amount: last.amount,
          date: last.voucherDate,
        },
        status: "CONFIRM",
        expiresAt: new Date(Date.now() + INTAKE_MS),
      },
    });
    await botReply(client, "Kya aap aakhri entry cancel karna chahte hain?\n" + last.kind + " " + last.voucherNumber + " | " + last.partyLedger + " | Rs " + last.amount + " | " + last.voucherDate + "\nConfirm karne ke liye 'haan' likhein, ya 'nahi'.", false);
    return;
  }
  if (intent === "daily_summary") {
    const summary = await generateAccountingReport({ clientId: client.id, kind: "daily_summary", text: body, now });
    await botReply(client, summary, false);
    return;
  }
  if (intent === "send_reminder") {
    const msg = await buildPaymentReminderText(client.id, client.name, extraction.party);
    await botReply(client, msg, false);
    return;
  }
  if (intent === "advice") {
    const replyText = (extraction.advice_reply || "GST aur accounting rules business aur item ke hisaab se badalte rehte hain.").trim();
    const withDisclaimer = /\bca\b/i.test(replyText) ? replyText : replyText + "\n(Note: Final decision aur compliance ke liye apne CA se confirm karein.)";
    await botReply(client, withDisclaimer, false);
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
    // Natural yes ("okay add kar do", "ok save kar do", "thik hai", "done") saves a complete entry.
    if (isAffirmativeConfirm(body)) {
      if (intake.status === "CONFIRM" && !nextQuestion(draft)) {
        await saveEntry(client, intake.id, draft, waMessageId);
        return;
      }
      await ask(client, intake.id, draft);
      return;
    }
    if (intent === "confirm") {
      if (intake.status === "CONFIRM" && !nextQuestion(draft)) {
        await saveEntry(client, intake.id, draft, waMessageId);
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
      await ask(client, intake.id, applyExtraction(draft, extraction, now, knownItems));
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
    const next = applyExtraction(emptyEntryDraft(body.slice(0, 500)), extraction, now, knownItems);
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
  let enrichedDraft = draft;
  if (draft.party && (!draft.mode || !draft.bankName)) {
    const learned = await loadPartyDefault(client.id, draft.party);
    if (learned) {
      const modeTitle = learned.defaultMode === "bank" ? "Bank" : learned.defaultMode === "cash" ? "Cash" : learned.defaultMode === "credit" ? "Credit" : "";
      enrichedDraft = {
        ...draft,
        mode: draft.mode || (modeTitle as EntryDraft["mode"]),
        bankName: draft.bankName || learned.defaultBank,
      };
    }
  }
  let question = nextQuestion(enrichedDraft);
  draft = enrichedDraft;
  const next: EntryDraft = { ...draft, asking: question?.field ?? "" };
  if (question?.field === "partyMode" || question?.field === "party") next.partyAsked = true;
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
  let billAdjustment: string | undefined;
  let duplicateWarning: string | undefined;
  let doubleEntryPreview: string | undefined;
  if (!question) {
    const t = totals(next);
    if (next.party && next.date && t.total > 0) {
      const dup = await prisma.voucherDraft.findFirst({
        where: {
          clientId: client.id,
          status: { not: "CANCELLED" },
          partyLedger: { equals: next.party, mode: "insensitive" },
          voucherDate: next.date,
          amount: t.total.toFixed(2),
        },
        select: { voucherNumber: true },
      });
      if (dup) duplicateWarning = "Kya ye dobara hai? Is party ke liye " + next.date + " ko Rs " + t.total.toLocaleString("en-IN") + " ki entry (" + dup.voucherNumber + ") pehle se hai.";
    }
    if ((next.kind === "receipt" || next.kind === "payment") && next.party && t.total > 0) {
      const { pendingBills } = await getPartyPendingBills(client.id, next.party, next.kind === "receipt" ? "SALES" : "PURCHASE");
      if (pendingBills.length) {
        billAdjustment = allocateBillsFifo(t.total, pendingBills, next.reference).summaryText;
      }
    }
    if (next.kind === "contra" && t.total > 0) {
      try {
        const de = buildDoubleEntry({ kind: "CONTRA", fromAccount: next.fromAccount || "Cash", toAccount: next.toAccount || "Bank Account", amount: t.total });
        doubleEntryPreview = formatDoubleEntryLines(de.entries);
      } catch {}
    } else if ((next.kind === "credit_note" || next.kind === "debit_note") && next.party && t.total > 0) {
      try {
        const de = buildDoubleEntry({
          kind: next.kind === "credit_note" ? "CREDIT_NOTE" : "DEBIT_NOTE",
          party: next.party,
          amount: t.taxable,
          gstRate: next.gstRate ?? 0,
          inclusive: false,
          businessState: client.gstin || client.businessState || "",
          partyState: next.gstin || next.partyState || "",
        });
        doubleEntryPreview = formatDoubleEntryLines(de.entries);
      } catch {}
    }
  }
  let extraWarnings = "";
  if (!question) {
    const ws = await prisma.workspace.findUnique({ where: { id: client.workspaceId }, select: { periodLockedBefore: true } });
    const t = totals(next);
    if (t.total > 0) {
      const synthetic = buildDoubleEntry({ kind: "RECEIPT", party: next.party || "Party", amount: t.total, mode: next.mode === "Bank" ? "bank" : "cash" });
      const report = validateVoucherInvariants({
        result: synthetic,
        party: next.party || "",
        voucherDate: next.date || "",
        lockedThroughDate: ws?.periodLockedBefore ?? "",
      });
      const notes = [...report.errors, ...report.warnings].map((w) => "⚠️ " + w.message);
      if (notes.length) extraWarnings = "\n" + notes.join("\n");
    }
  }
  const text = question
    ? question.text
    : confirmationText(next, {
        ownGstin: client.gstin ?? "",
        ownState: client.businessState ?? "",
        billAdjustment,
        duplicateWarning,
        doubleEntry: doubleEntryPreview,
      }) + extraWarnings + "\n💡 Dr/Cr samajhne ke liye 'kyun' likhein.";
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
  if (isCashParty(draft.party)) return "Cash";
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

async function saveEntry(client: CustomerClient, intakeId: string, draft: EntryDraft, waMessageId?: string) {
  const guard = await checkWorkspaceWriteGuard(client.workspaceId, draft.date);
  if (!guard.allowed) {
    await botReply(client, guard.reason || "Entry save nahi hui, kuch nahi badla.", false);
    return;
  }
  const mode = draft.mode || defaultMode(draft.kind);
  const t = totals(draft);
  if (draft.kind === "contra") {
    const fromAcc = draft.fromAccount || "Cash";
    const toAcc = draft.toAccount || "Bank Account";
    const de = buildDoubleEntry({ kind: "CONTRA", fromAccount: fromAcc, toAccount: toAcc, amount: t.total });
    const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind: "CONTRA" } });
    const number = "CNT-" + String(count + 1).padStart(4, "0");
    const voucher = await prisma.voucherDraft.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: client.id,
        kind: "CONTRA",
        voucherDate: draft.date,
        voucherNumber: number,
        partyLedger: toAcc,
        accountLedger: fromAcc,
        amount: t.total.toFixed(2),
        taxable: t.total.toFixed(2),
        source: "WHATSAPP",
        status: "PUSHED",
        waMessageId: waMessageId ?? null,
        ledgerEntries: de.entries,
        narration: draft.narration || draft.raw.slice(0, 240),
        lines: { create: [{ description: "Contra: " + fromAcc + " -> " + toAcc, amount: t.total.toFixed(2) }] },
      },
    });
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
    await recordTrainingExample({
      workspaceId: client.workspaceId,
      clientId: client.id,
      flow: "voucher",
      intent: draft.kind || "voucher",
      userMessage: draft.raw || "WhatsApp entry",
      verifiedOutput: {
        intent: draft.kind,
        party: draft.party || null,
        items: draft.items ?? null,
        amount: draft.amount,
        gst_rate: draft.gstRate,
        amount_includes_gst: draft.gstIncluded,
        date: draft.date || null,
        payment_mode: draft.mode || null,
      },
    });
    await recordAuditLog({ workspaceId: client.workspaceId, clientId: client.id, actor: client.name || client.phone, action: "CREATE_CONTRA", voucherId: voucher.id, voucherNumber: number, waMessageId: waMessageId ?? null, rawMessage: draft.raw, payload: { fromAcc, toAcc, amount: t.total, entries: de.entries } });
    await botReply(client, "✅ Contra save ho gaya: " + fromAcc + " -> " + toAcc + ", Rs " + t.total.toLocaleString("en-IN") + " (" + number + ").\nDr/Cr: " + formatDoubleEntryLines(de.entries));
    return;
  }
  if (draft.kind === "credit_note" || draft.kind === "debit_note") {
    const party = await ensureParty(client, draft);
    const kind = draft.kind === "credit_note" ? "CREDIT_NOTE" : "DEBIT_NOTE";
    const de = buildDoubleEntry({
      kind,
      party,
      amount: t.taxable,
      gstRate: draft.gstRate ?? 0,
      inclusive: false,
      businessState: client.gstin || client.businessState || "",
      partyState: draft.gstin || draft.partyState || "",
    });
    const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind } });
    const number = (kind === "CREDIT_NOTE" ? "CN-" : "DN-") + String(count + 1).padStart(4, "0");
    const voucher = await prisma.voucherDraft.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: client.id,
        kind,
        voucherDate: draft.date,
        voucherNumber: number,
        partyLedger: party,
        accountLedger: kind === "CREDIT_NOTE" ? "Sales Return" : "Purchase Return",
        amount: (de.gst?.total ?? t.total).toFixed(2),
        taxable: (de.gst?.taxable ?? t.taxable).toFixed(2),
        cgst: de.gst?.cgst ? de.gst.cgst.toFixed(2) : "",
        sgst: de.gst?.sgst ? de.gst.sgst.toFixed(2) : "",
        igst: de.gst?.igst ? de.gst.igst.toFixed(2) : "",
        gstin: draft.gstin === "UNREGISTERED" ? "" : draft.gstin,
        reference: draft.reference || "",
        waMessageId: waMessageId ?? null,
        ledgerEntries: de.entries,
        source: "WHATSAPP",
        status: "PUSHED",
        narration: draft.narration || draft.raw.slice(0, 240),
        lines: { create: [{ description: (kind === "CREDIT_NOTE" ? "Sales Return" : "Purchase Return") + " — " + party, amount: (de.gst?.taxable ?? t.taxable).toFixed(2), gstRate: String(draft.gstRate ?? 0) }] },
      },
    });
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
    await recordTrainingExample({
      workspaceId: client.workspaceId,
      clientId: client.id,
      flow: "voucher",
      intent: draft.kind || "voucher",
      userMessage: draft.raw || "WhatsApp entry",
      verifiedOutput: {
        intent: draft.kind,
        party: draft.party || null,
        items: draft.items ?? null,
        amount: draft.amount,
        gst_rate: draft.gstRate,
        amount_includes_gst: draft.gstIncluded,
        date: draft.date || null,
        payment_mode: draft.mode || null,
      },
    });
    await recordAuditLog({ workspaceId: client.workspaceId, clientId: client.id, actor: client.name || client.phone, action: "CREATE_" + kind, voucherId: voucher.id, voucherNumber: number, waMessageId: waMessageId ?? null, rawMessage: draft.raw, payload: { party, amount: de.gst?.total ?? t.total, reference: draft.reference, entries: de.entries } });
    await botReply(client, "✅ " + (kind === "CREDIT_NOTE" ? "Credit Note" : "Debit Note") + " " + number + " ban gaya: " + party + ", Rs " + (de.gst?.total ?? t.total).toLocaleString("en-IN") + (draft.reference ? " (Ref: " + draft.reference + ")" : "") + ".\nDr/Cr: " + formatDoubleEntryLines(de.entries));
    return;
  }
  if (draft.kind === "journal") {
    if (!draft.journalLines || draft.journalLines.length < 2) {
      await botReply(client, "Journal entry ke liye kam se kam ek Debit aur ek Credit ledger line chahiye.", false);
      return;
    }
    const de = buildDoubleEntry({ kind: "JOURNAL", lines: draft.journalLines });
    const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind: "JOURNAL" } });
    const number = "JRN-" + String(count + 1).padStart(4, "0");
    const voucher = await prisma.voucherDraft.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: client.id,
        kind: "JOURNAL",
        voucherDate: draft.date,
        voucherNumber: number,
        partyLedger: draft.journalLines[0].ledger,
        accountLedger: "Journal",
        amount: de.totalDebit.toFixed(2),
        taxable: de.totalDebit.toFixed(2),
        waMessageId: waMessageId ?? null,
        ledgerEntries: de.entries,
        source: "WHATSAPP",
        status: "PUSHED",
        narration: draft.narration || draft.raw.slice(0, 240),
        lines: { create: de.entries.map((e) => ({ description: e.side + " " + e.ledger, amount: e.amount.toFixed(2) })) },
      },
    });
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
    await recordTrainingExample({
      workspaceId: client.workspaceId,
      clientId: client.id,
      flow: "voucher",
      intent: draft.kind || "voucher",
      userMessage: draft.raw || "WhatsApp entry",
      verifiedOutput: {
        intent: draft.kind,
        party: draft.party || null,
        items: draft.items ?? null,
        amount: draft.amount,
        gst_rate: draft.gstRate,
        amount_includes_gst: draft.gstIncluded,
        date: draft.date || null,
        payment_mode: draft.mode || null,
      },
    });
    await recordAuditLog({ workspaceId: client.workspaceId, clientId: client.id, actor: client.name || client.phone, action: "CREATE_JOURNAL", voucherId: voucher.id, voucherNumber: number, waMessageId: waMessageId ?? null, rawMessage: draft.raw, payload: { entries: de.entries } });
    await botReply(client, "✅ Journal " + number + " save ho gaya (Rs " + de.totalDebit.toLocaleString("en-IN") + ").\nDr/Cr: " + formatDoubleEntryLines(de.entries));
    return;
  }
  const party = await ensureParty(client, draft);
  if (draft.kind === "payment" || draft.kind === "receipt") {
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
    await saveLedger(
      client,
      { kind: draft.kind === "payment" ? "PAYMENT" : "RECEIPT", party, amount: t.total.toFixed(2), mode: mode === "Credit" ? "" : mode, date: draft.date },
      draft.raw || "WhatsApp entry",
      { bankName: draft.bankName, reference: draft.reference, waMessageId },
    );
    return;
  }
  const kind = draft.kind === "purchase" ? "PURCHASE" : "SALES";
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
    partyState: draft.partyState,
    waMessageId,
    reference: draft.reference,
    settle: paidNow > 0 ? { amount: paidNow, mode: draft.mode === "Bank" ? "Bank" : "Cash" } : undefined,
  });
  const savedAfter = await prisma.intake.findUnique({ where: { id: intakeId }, select: { status: true } });
  if (savedAfter?.status === "POSTED") {
    if (draft.party) {
      const learnedMode = draft.mode === "Bank" ? "bank" : draft.mode === "Cash" ? "cash" : draft.mode === "Credit" ? "credit" : "";
      await learnPartyDefault({
        workspaceId: client.workspaceId,
        clientId: client.id,
        partyName: draft.party,
        mode: learnedMode,
        bankName: draft.bankName || "",
        items: draft.items,
      }).catch(() => {});
    }
    await recordTrainingExample({
      workspaceId: client.workspaceId,
      clientId: client.id,
      flow: "voucher",
      intent: draft.kind || "voucher",
      userMessage: draft.raw || "WhatsApp entry",
      verifiedOutput: {
        intent: draft.kind,
        party: draft.party || null,
        items: draft.items ?? null,
        amount: draft.amount,
        gst_rate: draft.gstRate,
        amount_includes_gst: draft.gstIncluded,
        date: draft.date || null,
        payment_mode: draft.mode || null,
      },
    });
  }
}

const NEW_REPORTS = new Set<AccountingReportKind>([
  "daybook", "cash_balance", "bank_balance", "party_ledger", "receivables", "payables", "stock", "profit_loss", "balance_sheet", "gst_summary",
]);

async function sendReport(client: CustomerClient, body: string, extraction: Extraction) {
  if (extraction.report_kind && NEW_REPORTS.has(extraction.report_kind as AccountingReportKind)) {
    const out = await generateAccountingReport({
      clientId: client.id,
      kind: extraction.report_kind as AccountingReportKind,
      text: body,
      party: extraction.party,
      role: "owner",
    });
    await botReply(client, out, false);
    return;
  }
  if (await sendSelfServiceReport(client, body)) {
    return;
  }
  if (extraction.report_kind && (await sendSelfServiceReport(client, extraction.report_kind + " " + body))) {
    return;
  }
  await botReply(client, "Kaunsi report chahiye? daybook, cash balance, bank balance, receivables (lena), payables (dena), stock, profit & loss, balance sheet, sales, purchase ya gst.", false);
}

/** "client add ...": adds a party, or fills in details on the matching existing one. */
async function saveParty(client: CustomerClient, details: PartyDetails, overwrite = false) {
  if (!details.name || details.name.length < 2) {
    await botReply(client, "Client/party ka naam bhi likhiye, jaise: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5", false);
    return;
  }
  if (details.gstin) {
    const check = validatePartyGstin(details.gstin);
    if (!check.ok) {
      await botReply(client, "GSTIN galat hai: " + check.error, false);
      return;
    }
    details.gstin = check.gstin;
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

async function saveLedger(
  client: CustomerClient,
  entry: LedgerEntry,
  raw: string,
  extra: { bankName?: string; reference?: string; waMessageId?: string } = {},
) {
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
  const numAmount = Number(entry.amount);
  const mode = entry.mode || "Cash";
  const modeKey = /bank|upi/i.test(mode) ? "bank" : "cash";
  const de = buildDoubleEntry(
    entry.kind === "RECEIPT"
      ? { kind: "RECEIPT", party, amount: numAmount, mode: modeKey, bankName: extra.bankName }
      : { kind: "PAYMENT", partyOrExpense: party, amount: numAmount, mode: modeKey, bankName: extra.bankName },
  );
  const { pendingBills, netBalance } = await getPartyPendingBills(client.id, party, entry.kind === "RECEIPT" ? "SALES" : "PURCHASE");
  const fifo = pendingBills.length ? allocateBillsFifo(numAmount, pendingBills, extra.reference) : null;
  const count = await prisma.voucherDraft.count({ where: { clientId: client.id, kind: entry.kind } });
  const number = (entry.kind === "PAYMENT" ? "PMT-" : "RCT-") + String(count + 1).padStart(4, "0");
  const voucher = await prisma.voucherDraft.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      kind: entry.kind,
      voucherDate: entry.date,
      voucherNumber: number,
      partyLedger: party,
      accountLedger: extra.bankName || mode,
      amount: entry.amount,
      taxable: entry.amount,
      reference: extra.reference || (fifo?.allocations[0]?.voucherNumber ?? ""),
      waMessageId: extra.waMessageId ?? null,
      ledgerEntries: de.entries,
      source: "WHATSAPP",
      status: "PUSHED",
      narration: raw.slice(0, 240),
      lines: { create: [{ description: label + " " + (entry.kind === "PAYMENT" ? "to " : "from ") + party, amount: entry.amount }] },
    },
  });
  await recordAuditLog({
    workspaceId: client.workspaceId,
    clientId: client.id,
    actor: client.name || client.phone,
    action: "CREATE_" + entry.kind,
    voucherId: voucher.id,
    voucherNumber: number,
    waMessageId: extra.waMessageId ?? null,
    rawMessage: raw,
    payload: { party, amount: numAmount, mode, entries: de.entries, fifo: fifo?.summaryText },
  });
  let cashWarn = "";
  if (entry.kind === "PAYMENT" && modeKey === "cash") {
    const { cash } = await computeCashAndBankBalances(client.id);
    if (cash < 0) cashWarn = "\nAlert: Cash balance negative (" + "Rs " + cash.toLocaleString("en-IN") + ") ho gaya hai.";
  }
  const remaining = Math.max(0, Math.round((netBalance - numAmount) * 100) / 100);
  await recordTrainingExample({
    workspaceId: client.workspaceId,
    clientId: client.id,
    flow: "voucher",
    intent: entry.kind.toLowerCase(),
    userMessage: raw,
    verifiedOutput: { intent: entry.kind.toLowerCase(), party, amount: entry.amount, payment_mode: extra.bankName || mode, date: entry.date },
  });
  const direction = entry.kind === "PAYMENT" ? party + " ko" : party + " se";
  await botReply(
    client,
    "✅ " + label + " save ho gaya: ₹" + entry.amount + " " + direction + " (" + (extra.bankName || mode) + "), " + entry.date + ". No. " + number +
      (fifo ? "\nAdjust: " + fifo.summaryText : "") +
      (netBalance > 0 ? "\nBaaki bacha: Rs " + remaining.toLocaleString("en-IN") : "") +
      (known ? "" : "\nNayi party list me jod di: " + party) +
      cashWarn,
  );
}
function example(kind: LedgerEntry["kind"]): string {
  return kind === "PAYMENT" ? "payment 5000 to Sharma Steel cash" : "receipt 3000 from Ramesh Traders upi";
}
