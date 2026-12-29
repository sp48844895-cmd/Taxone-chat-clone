import { buildWorkspaceAiContext } from "@/server/ai-context";
import { recordTrainingExample } from "@/server/ai-training";
import "server-only";

import { aiUsageContext, withAiUsageContext } from "@/lib/ai-usage/record";
import "@/server/ai-usage-store";

import { prisma } from "@/lib/db";
import { postingKey } from "@/lib/books/helpers";
import { isUniqueViolation } from "@/server/errors";
import type { Prisma, WriteIntent } from "@prisma/client";

import { allocateBillsFifo, buildDoubleEntry, explainVoucherInPlainHindi, formatDoubleEntryLines, toPaise, validateVoucherInvariants, type DoubleEntryResult } from "@/lib/accounting/engine";
import { matchExpenseHead } from "@/lib/accounting/hinglish";
import { isCasualConversationMessage, matchExactControlCommand } from "@/lib/ai/router";
import { exactControl, liveAiConfigured, parseButtonAction, understandLiveTurn } from "@/lib/ai/live-turn";
import { wordQuestion } from "@/lib/ai/ask-wording";
import { retrieveRagContext } from "@/lib/ai/rag";
import { movesStockKind, ruleFor } from "@/lib/desk/voucher-rules";
import { resolveItemHsnAndGst } from "@/lib/accounting/hsn";
import { applySpecHsnReply, billNeedsHsn, hsnSettled, HSN_BUTTONS, hsnAskText, nextHsnQuestion, specHsnFields } from "@/lib/accounting/hsn-flow";
import { applyPurchaseConfirmTurn, inPurchaseConfirmFlow, preparePurchaseConfirm, purchaseReadyToSave, resetPurchaseConfirm } from "@/lib/desk/purchase-confirm";
import { openingStockValue, stockDraftStep } from "@/lib/stock/intake-step";
import { extractExplicitPrice, priceItemBill, priceLinesFromSavedRates, hasMoneyWord, findStockRow } from "@/lib/desk/item-bill";
import { readModeAnswer } from "@/lib/desk/voucher-merge";
import { resolvePurchasePurpose, readPurposeAnswer, purposeFromWords, flowImpactLines, fixedAssetLedger } from "@/lib/accounting/transaction-flow";
import { mergeVoucherTurn } from "@/lib/desk/voucher-merge";
import type { ItemSpec } from "@/lib/stock/parse";
import { unitOf } from "@/lib/stock/match";
import { runFixedBusinessMetric, type FixedMetricName } from "@/server/metrics";
import { captureServerError } from "@/server/monitoring";
import { checkRbacPermission, listWhatsAppRoles, parseRoleCommand, resolveWhatsAppRole, upsertWhatsAppRole, type WhatsAppRoleValue } from "@/server/rbac";
import { issueVoucherNumber } from "@/server/ledger/post";
import { checkWorkspaceWriteGuard, createReversalVoucher, DRAFT_TTL_MS, learnPartyDefault, loadPartyDefault, logMisparse } from "@/server/phase3-trust";
import { validatePartyGstin } from "@/lib/accounting/states";
import {
  buildPaymentReminderText,
  computeCashAndBankBalances,
  generateAccountingReport,
  getPartyPendingBills,
  recordAuditLog,
  type AccountingReportKind,
  type AuditLogInput,
} from "@/server/accounting-reports";
import { HELP_TEXT, type LedgerEntry, type PartyDetails } from "@/lib/desk/customer-commands";
import { emptyDraft, type IntakeDraft } from "@/lib/desk/fields";
import {
  applyDraftHsnReply,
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
  type AskField,
  type EntryDraft,
  type Extraction,
  ruleExtract,
} from "@/lib/desk/nlu";
import { understandMessage } from "@/lib/desk/nlu-ai";
import { applyPartyMatchToDraft, parsePartyButton, partyChoiceButtons } from "@/lib/desk/party-draft";
import { matchParty, partyUpdates, pickParty, wantsOverwrite, type PartyRecord } from "@/lib/desk/party-match";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { BOT_GREETING, BOT_UNSURE } from "@/lib/whatsapp/bot-messages";
import { botReply, botReplyWithButtons, outsideCollection } from "@/server/bot-reply";
import { decideIntent, dryRunGuards, holdForApproval, listIntents, needsApproval, notifyApprovers, tellRequester } from "@/server/intents";
import { parseApprovalCommand, type ApprovalCommand } from "@/lib/intents/guards";
import { can } from "@/lib/permissions";
import { aiGate } from "@/server/credits";
import { ChatError } from "@/server/errors";
import { parseInviteCommand } from "@/lib/intents/team-commands";
import { parseCollectionCommand, type CollectionCommand } from "@/lib/collections/ageing";
import { cancelBatch, prepareBatch, sendBatch } from "@/server/collections";
import { createLinkCode } from "@/server/team-link";
import { cancelOpenIntake, continueOpenIntake, postIntake, sendSelfServiceReport } from "@/server/desk-flow";
import { answerBooksQuestion, handlePdfRequest, isPdfRequest, sendVoucherInvoice } from "@/server/books-question";
import { handleBatchText, isBatchIntake } from "@/server/media-flow";
import { MONEY_HELP, rupees } from "@/lib/money/report";
import { qtyText } from "@/lib/stock/report";
import { handleMoneyIntake, handleMoneyText, isMoneyIntake, startMoneyFromCasual, startMoneyFromUnderstanding } from "@/server/money";
import { readCasualMessage } from "@/lib/money/ai";
import { aiEnabled, aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { allCategories } from "@/lib/money/categories";
import { STOCK_HELP } from "@/lib/stock/report";
import { handleStockIntake, handleStockText, isStockIntake, isStockMultiBatchIntake, startItemFromAi } from "@/server/stock";
import { readMultiStockAdds } from "@/lib/stock/multi-add";
import { parseStockBatchButton } from "@/lib/stock/stock-batch";
import { isFillerItemName, readStockCommand } from "@/lib/stock/parse";
import {
  applyPendingEdit,
  isCashParty,
  isNewTransactionMessage,
  isReportMessage,
  isSkipCommand,
  isStockAddMessage,
  readPendingEdit,
} from "@/lib/desk/items";
import { ensureMemberThread, loadConversationClient, threadOf } from "@/server/conversation";

type CustomerClient = NonNullable<Awaited<ReturnType<typeof loadClient>>>;

const INTAKE_MS = DRAFT_TTL_MS;

/**
 * Below the AI turn, messages are read by rules alone. With the AI on, the
 * AI turn has already handled everything except plain commands; with it off,
 * rules are all there is. Either way no second model is asked.
 */
const RULES_ONLY = { apiKey: "", mode: "mock", model: "", timeoutMs: 0 };
const ENTRY_INTENTS = new Set(["sale", "purchase", "payment", "receipt", "contra", "credit_note", "debit_note", "journal", "clarify_reply"]);

/** Personal income/expense tracker (not formal receipt/payment vouchers). Off by default for business WhatsApp. */
function moneyTrackerEnabled(): boolean {
  const raw = (process.env.MONEY_TRACKER_ENABLED ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** Asked back when the bot cannot tell what entry the customer wants: nothing is saved and no report is sent. */
function unsureText(body: string): string {
  if (isCasualConversationMessage(body)) {
    return BOT_GREETING;
  }
  return BOT_UNSURE;
}

/** The books client with the sender's phone and thread laid over it (see conversation.ts). */
async function loadClient(workspaceId: string, clientId: string) {
  return loadConversationClient(workspaceId, clientId);
}

async function openIntake(clientId: string) {
  return prisma.intake.findFirst({
    where: { clientId, status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
}

async function recentHistory(client: CustomerClient) {
  const rows = await prisma.message.findMany({
    where: { clientId: threadOf(client), type: "TEXT" },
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

export async function handleCustomerText(
  workspaceId: string,
  clientId: string,
  body: string,
  waMessageId?: string,
  options: { isVoiceTranscript?: boolean; skipLive?: boolean } = {},
): Promise<void> {
  if (!aiUsageContext()) return withAiUsageContext({ workspaceId, clientId }, () => handleCustomerText(workspaceId, clientId, body, waMessageId, options));
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  const userRole: WhatsAppRoleValue = await resolveWhatsAppRole(client.workspaceId, client.phone);
  let earlyIntake = await openIntake(threadOf(client));
  if (earlyIntake && readPartyAdd(earlyIntake.parsed)) {
    if (await handlePartyAddReply(client, earlyIntake, body)) return;
    // Not an answer to the party card: the card is dropped, carry on.
    earlyIntake = null;
  }
  if (/^party_add_(yes|no):/.test(body.trim())) {
    await botReply(client, "Ye party pehle hi save ya cancel ho chuki hai.", false);
    return;
  }
  if (earlyIntake && isStockMultiBatchIntake(earlyIntake.parsed)) {
    const outcome = await handleStockIntake(client, earlyIntake, body, undefined, waMessageId);
    if (outcome !== "unrelated") return;
  }
  if (parseStockBatchButton(body) && earlyIntake && isStockIntake(earlyIntake.parsed)) {
    await handleStockIntake(client, earlyIntake, body, undefined, waMessageId);
    return;
  }
  const multiStockMsg = readMultiStockAdds(body);
  if (multiStockMsg && multiStockMsg.specs.length >= 2) {
    if (await handleStockText(client, body)) return;
  }
  // Out of credits (and enforcement is on): the rules take over for free.
  const gate = liveAiConfigured() && !options.skipLive ? await aiGate(client.workspaceId) : null;
  if (gate?.notice) await botReply(client, gate.notice, false);
  if (gate && !gate.allowed) {
    const usage = aiUsageContext();
    if (usage) usage.blocked = true;
  }
  if (gate?.allowed && !parseRoleCommand(body) && !parseInviteCommand(body) && !parseCollectionCommand(body) && !parseApprovalCommand(body) && !(!earlyIntake && ruleOwnsMessage(body))) {
    const handled = await handleLiveAiTurn(client, body, waMessageId, userRole, Boolean(options.isVoiceTranscript));
    if (handled === true) return;
    // The AI recognised a command the rules carry out (undo, add party,
    // reminder): run it through them in its plain form.
    if (handled && handled.reroute !== body) {
      return handleCustomerText(workspaceId, clientId, handled.reroute, waMessageId, { ...options, skipLive: true });
    }
  }
  const approvalCmd = parseApprovalCommand(body);
  if (approvalCmd) {
    await handleApprovalCommand(client, approvalCmd, userRole);
    return;
  }
  const collectionCmd = parseCollectionCommand(body);
  if (collectionCmd) {
    await handleCollectionCommand(client, collectionCmd, userRole);
    return;
  }
  const inviteCmd = parseInviteCommand(body);
  if (inviteCmd) {
    if (!can({ via: "whatsapp", role: userRole }, "team.manage")) {
      await botReply(client, "🔒 Team me kisi ko jodna sirf Owner kar sakte hain.", false);
      return;
    }
    const code = await createLinkCode(client.workspaceId, inviteCmd.role, client.phone);
    await botReply(
      client,
      "👥 " + (inviteCmd.role === "STAFF" ? "Staff" : "Accountant") + " ke liye code: *" + code + "*\n\nUnhe bolein ki apne WhatsApp se isi number par ye bhejein:\n*join " + code + "*\n\nCode 24 ghante chalega aur ek hi baar use hoga.",
      false,
    );
    return;
  }
  const roleCmd = parseRoleCommand(body);
  if (roleCmd) {
    const perm = checkRbacPermission(userRole, "manage_roles");
    if (!perm.allowed) {
      await botReply(client, perm.reason || "🔒 Sirf Owner roles manage kar sakte hain.", false);
      return;
    }
    if (roleCmd.kind === "list_roles") {
      const members = await listWhatsAppRoles(client.workspaceId);
      const lines = members.map((m) => "• " + m.phone + " — *" + m.role + "*" + (m.name && m.name !== m.phone ? " (" + m.name + ")" : ""));
      await botReply(client, "👥 *WhatsApp Team Roles*\n\n" + (lines.length ? lines.join("\n") : "Abhi koi team member set nahi hai.") + "\n\n_Role set karne ke liye:_ role 9876543210 staff|accountant|owner", false);
      return;
    }
    const saved = await upsertWhatsAppRole(client.workspaceId, roleCmd.phone, roleCmd.role);
    if (roleCmd.role !== "OWNER") await ensureMemberThread(client.workspaceId, saved.phone);
    await botReply(client, "✅ Role update ho gaya: *" + saved.phone + "* → *" + saved.role + "*", false);
    return;
  }
  let intake = earlyIntake ?? (await openIntake(threadOf(client)));

  const cancelConfirm = intake ? readCancelConfirm(intake.parsed) : null;
  if (intake && cancelConfirm) {
    const trimmed = body.trim().toLowerCase();
    if (!isNegativeCancel(body) && (/^(haan|han|ha|yes|y|ok|okay|confirm|kar do|theek|thik)[s.!]*$/i.test(trimmed) || isAffirmativeConfirm(body))) {
      const revPerm = checkRbacPermission(userRole, "reverse_entry");
      if (!revPerm.allowed) {
        await botReply(client, revPerm.reason || "🔒 Reversal allowed nahi hai.", false);
        return;
      }
      const guard = await checkWorkspaceWriteGuard(client.workspaceId, cancelConfirm.date);
      if (!guard.allowed) {
        await botReply(client, guard.reason || "Entry reverse nahi hui, kuch nahi badla.", false);
        return;
      }
      // Reversing the ledger, restoring the stock and closing the draft must stand or fall
      // together: a crash between them would leave the entry reversed but the stock consumed.
      const reversalIntakeId = intake.id;
      const rev = await prisma.$transaction(async (tx) => {
        const created = await createReversalVoucher(
          {
            workspaceId: client.workspaceId,
            clientId: client.id,
            originalVoucherId: cancelConfirm.voucherId,
            waMessageId: waMessageId ?? null,
            reason: "User undo: " + cancelConfirm.voucherNumber,
          },
          tx,
        );
        await tx.stockMovement.deleteMany({ where: { voucherId: cancelConfirm.voucherId } });
        await tx.intake.update({ where: { id: reversalIntakeId }, data: { status: "POSTED" } });
        await recordAuditLog(
          {
            workspaceId: client.workspaceId,
            clientId: client.id,
            actor: client.name || client.phone,
            action: "REVERSAL_VOUCHER",
            voucherId: created?.reversalId ?? cancelConfirm.voucherId,
            voucherNumber: created?.reversalNumber ?? cancelConfirm.voucherNumber,
            waMessageId: waMessageId ?? null,
            rawMessage: body,
            payload: { ...cancelConfirm, reversalId: created?.reversalId, reversalNumber: created?.reversalNumber },
          },
          tx,
        );
        return created;
      });
      await botReply(client, "Entry reverse ho gayi (" + (rev?.reversalNumber || cancelConfirm.voucherNumber) + "): " + cancelConfirm.kind + " " + cancelConfirm.voucherNumber + " (" + cancelConfirm.party + ", Rs " + cancelConfirm.amount + "). Purani entry audit ke liye safe hai aur reversal entry save ho gayi.");
      return;
    }
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, entry cancel nahi ki. Sab pehle jaisa safe hai.", false);
    return;
  }
  if (intake && isStockIntake(intake.parsed)) {
    const outcome = await handleStockIntake(client, intake, body, undefined, waMessageId);
    if (outcome !== "unrelated") {
      return;
    }
    // A new command: the stock draft was dropped, handle the message as new.
    intake = null;
  }
  let draft = intake ? readEntryDraft(intake.parsed) : null;
  const controlCmd = matchExactControlCommand(body);
  if (intake && draft && controlCmd?.kind === "edit") {
    await botReply(client, "✏️ Kya badalna hai batao?\n_Example: party Ramesh · amount 5000 · mode cash · date 20-12-2026_", false);
    return;
  }
  if (intake && draft && controlCmd?.kind === "cancel") {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, chalti entry cancel kar di. Kuch save nahi hua.", false);
    return;
  }
  if (intake && draft && (inPurchaseConfirmFlow(draft) || parseButtonAction(body))) {
    if (await handlePurchaseConfirmReply(client, intake.id, draft, body, waMessageId, userRole)) return;
  }
  if (intake && draft && (draft.asking === "hsn" || draft.asking === "hsnUnknown" || draft.asking === "hsnCategory" || draft.asking === "hsnConfirm")) {
    const hsnTurn = applyDraftHsnReply(draft, body);
    if (hsnTurn) {
      await ask(client, intake.id, hsnTurn.draft, hsnTurn.reply);
      return;
    }
  }
  if (intake && draft && controlCmd?.kind === "confirm" && intake.status === "CONFIRM" && !nextQuestion(draft)) {
    if (draft.kind === "purchase" && !purchaseReadyToSave(draft)) {
      await ask(client, intake.id, draft);
      return;
    }
    await saveEntry(client, intake.id, draft, waMessageId, userRole);
    return;
  }
  if (intake && draft && controlCmd?.kind === "kyun") {
    await explainDraft(client, draft);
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
      await ask(client, intake.id, resetPurchaseConfirm(applyPendingEdit(draft, edit)), "✏️ Badal diya.");
      return;
    }
    // A new topic while an entry is pending: drop the old entry and handle the new message as new.
    const stockRows = isStockAddMessage(body) || /^\s*(stock|item)\b/i.test(body)
      ? await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { id: true, name: true, aliases: true, unit: true }, take: 5000 })
      : [];
    const stockCommand = stockRows.length || isStockAddMessage(body) || /^\s*(stock|item)\b/i.test(body) ? readStockCommand(body, stockRows, new Date()) : null;
    const stockAdd = Boolean(
      stockCommand && (stockCommand.kind === "add_item" || stockCommand.kind === "add_item_batch") && isStockAddMessage(body),
    );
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
    const btn = parsePartyButton(body);
    const answer = btn && btn.intakeId === intake.id ? (btn.kind === "new" ? "naya" : String(btn.index + 1)) : body;
    const picked = pickParty(answer, draft.partyChoices);
    if (picked === null) {
      await botReplyWithButtons(client, "Samajh nahi aaya.\n\n" + partyChoiceText(draft), partyChoiceButtons(intake.id, draft.partyChoices), {
        important: false,
        footer: "Number likhiye ya button dabayein",
      });
      return;
    }
    const chosen = picked === "new" ? undefined : draft.partyChoices.find((choice) => choice.id === picked);
    const next: EntryDraft = chosen
      ? { ...draft, partyId: chosen.id, party: chosen.name, partyStatus: "existing", partyChoices: [], asking: "" }
      : { ...draft, partyId: "", partyStatus: "new", partyChoices: [], asking: "" };
    next.partyFor = partyLookupKey(next);
    await ask(client, intake.id, next);
    return;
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
      if (metricKind === "cash_flow_forecast" || metricKind === "item_margin_summary") {
        const perm = checkRbacPermission(userRole, "view_pnl_cashflow");
        if (!perm.allowed) { await botReply(client, perm.reason || "🔒 Access restricted.", false); return; }
      }
      const out = await runFixedBusinessMetric({ workspaceId: client.workspaceId, clientId: client.id, metric: metricKind });
      await botReply(client, out.summaryText, false);
      return;
    }
  }
  if (!draft && isPdfRequest(body)) {
    await handlePdfRequest(client, body);
    return;
  }
  if (!draft && controlCmd?.kind === "menu") {
    await botReply(
      client,
      [
        "👋 *TaxOne Quick Menu*",
        "",
        "• *Receipt:* _Ramesh se 5000 cash mila_",
        "• *Payment:* _Sharma Traders ko 12000 bank diya_",
        "• *Sale / Purchase:* _Ramesh ko 10000 ka sale_",
        "• *Stock:* _item add Cement 250 rs 100 bag_",
        "• *Reports:* _cash balance_ · _receivables_ · _daybook_",
        "• *Bill / Voice:* Bill photo ya voice note bhej dein",
        "",
        "Bas normal Hinglish mein likh dein — kuch bhi bina confirm ke save nahi hoga.",
      ].join("\n"),
      false,
    );
    return;
  }
  if (!draft && controlCmd?.kind === "undo") {
    const revPerm = checkRbacPermission(userRole, "reverse_entry");
    if (!revPerm.allowed) {
      await botReply(client, revPerm.reason || "🔒 Reversal sirf Owner ya Accountant kar sakte hain.", false);
      return;
    }
  }
  if (!draft) {
    if (isCasualConversationMessage(body)) {
      await botReply(client, unsureText(body), false);
      return;
    }
    if (await handleStockText(client, body)) return;
    if (await answerBooksQuestion(client, body, { early: true })) return;
    if (moneyTrackerEnabled() && (await handleMoneyText(client, body))) return;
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
  }, { settings: RULES_ONLY });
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
    await botReply(client, HELP_TEXT + (moneyTrackerEnabled() ? "\n\n" + MONEY_HELP : "") + "\n\n" + STOCK_HELP, false);
    return;
  }
  if (moneyTrackerEnabled() && (intent === "income" || intent === "expense") && !draft) {
    await startMoneyFromUnderstanding(client, body, extraction, now);
    return;
  }
  if (intent === "cancel_last_entry") {
    const revPerm = checkRbacPermission(userRole, "reverse_entry");
    if (!revPerm.allowed) { await botReply(client, revPerm.reason || "🔒 Reversal sirf Owner ya Accountant kar sakte hain.", false); return; }
    const last = await prisma.voucherDraft.findFirst({
      where: { clientId: client.id, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
    });
    if (!last) {
      await botReply(client, "Cancel karne ke liye koi active voucher nahi mila.", false);
      return;
    }
    await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
    await prisma.intake.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: threadOf(client),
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
    await proposeParty(
      client,
      {
        name: extraction.party ?? "",
        gstin: (extraction.gstin ?? "").toUpperCase(),
        phone: normalizePhone(extraction.phone ?? "") ?? "",
        email: extraction.email ?? "",
      },
      wantsOverwrite(body),
      body,
    );
    return;
  }
  if (!draft) {
    if (await answerBooksQuestion(client, body)) {
      return;
    }
  }
  if (intent === "report") {
    await sendReport(client, body, extraction, userRole);
    return;
  }
  if (draft && intake) {
    // Natural yes ("okay add kar do", "ok save kar do", "thik hai", "done") saves a complete entry.
    if (isAffirmativeConfirm(body)) {
      if (intake.status === "CONFIRM" && !nextQuestion(draft)) {
        if (draft.kind === "purchase" && !purchaseReadyToSave(draft)) {
          await ask(client, intake.id, draft);
          return;
        }
        await saveEntry(client, intake.id, draft, waMessageId, userRole);
        return;
      }
      await ask(client, intake.id, draft);
      return;
    }
    if (intent === "confirm") {
      if (intake.status === "CONFIRM" && !nextQuestion(draft)) {
        if (draft.kind === "purchase" && !purchaseReadyToSave(draft)) {
          await ask(client, intake.id, draft);
          return;
        }
        await saveEntry(client, intake.id, draft, waMessageId, userRole);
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
      await ask(client, intake.id, resetPurchaseConfirm(applyExtraction(draft, extraction, now, knownItems)));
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
  if (
    (ENTRY_INTENTS.has(intent) && intent !== "clarify_reply") ||
    (hasEntryFields(extraction) && (extraction.amount || (extraction.items?.length ?? 0) > 1))
  ) {
    const next = applyExtraction(emptyEntryDraft(body.slice(0, 500)), extraction, now, knownItems);
    const created = await prisma.intake.create({
      data: { workspaceId: client.workspaceId, clientId: threadOf(client), raw: body, parsed: next, status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    await ask(client, created.id, next);
    return;
  }
  const settings = aiSettingsFromEnv();
  if (!draft && aiEnabled(settings) && /\d/.test(body)) {
    const custom = await prisma.moneyCategory.findMany({ where: { clientId: client.id }, select: { type: true, name: true } });
    const lists = { INCOME: allCategories("INCOME", custom as { type: "INCOME" | "EXPENSE"; name: string }[]), EXPENSE: allCategories("EXPENSE", custom as { type: "INCOME" | "EXPENSE"; name: string }[]) };
    const casual = await readCasualMessage(body, lists, settings, globalThis.fetch as unknown as FetchLike, now);
    if (moneyTrackerEnabled() && casual && (casual.intent === "income" || casual.intent === "expense") && (await startMoneyFromCasual(client, body, casual, now))) return;
    if (casual?.intent === "add_item" && casual.itemName) {
      await startItemFromAi(client, { name: casual.itemName, unit: casual.unit, salePrice: casual.salePrice, opening: casual.opening, packUnit: casual.packUnit, packSize: casual.packSize, ratePer: casual.ratePer, openUnit: casual.openUnit }, body);
      return;
    }
  }
  await botReply(client, unsureText(body), false);
}

function hasEntryFields(extraction: Extraction): boolean {
  return Boolean(
    extraction.amount ||
      extraction.party ||
      (extraction.items?.length ?? 0) > 0 ||
      extraction.gst_rate != null ||
      extraction.amount_includes_gst != null ||
      extraction.date ||
      extraction.payment_mode ||
      extraction.invoice_no,
  );
}

/**
 * Fills HSN and the fixed GST rate from the saved item whenever the bill names something the
 * business already has on record. Without this the bot asks for an HSN it stored itself
 * minutes earlier, because the code sits on the item line while the HSN question reads the
 * draft. A saved code counts as confirmed: the user approved it when the item was created.
 */
async function applySavedItemTax(client: CustomerClient, draft: EntryDraft): Promise<EntryDraft> {
  const lines = draft.items ?? [];
  if (!lines.some((l) => l.name?.trim())) return draft;
  const rows = (
    await prisma.stockItem.findMany({
      where: { clientId: client.id },
      select: { name: true, modelName: true, aliases: true, unit: true, hsn: true, gstRate: true, salePrice: true, purchasePrice: true },
      take: 200,
    })
  ).map((i) => ({
    name: i.name,
    modelName: i.modelName || undefined,
    aliases: i.aliases,
    unit: i.unit,
    hsn: i.hsn || undefined,
    gstRate: Number(i.gstRate),
    salePrice: Number(i.salePrice),
    purchasePrice: Number(i.purchasePrice),
  }));
  if (!rows.length) return draft;

  let next: EntryDraft = draft;

  // Rates the business already saved: a known item should be priced, not asked about.
  if (movesStockKind(draft.kind) && lines.some((l) => l.qty && !((l.amount ?? 0) > 0))) {
    const priced = priceLinesFromSavedRates(lines, rows, draft.kind);
    if (priced) next = { ...next, items: priced.lines, amount: priced.total };
  }

  // A code the user approved when the item was created never needs approving again.
  const settled = hsnSettled({ hsn: next.hsn ?? "", hsnConfirmed: Boolean(next.hsnConfirmed), hsnSkipped: Boolean(next.hsnSkipped) });
  if (billNeedsHsn(next.kind) && !settled && next.items?.length) {
    const enriched = next.items.map((line) => {
      const row = line.name ? findStockRow(line.name, rows) : null;
      if (!row?.hsn) return line;
      const savedGst = Number(row.gstRate);
      return {
        ...line,
        hsn: line.hsn || row.hsn,
        gstRate: line.gstRate ?? (savedGst > 0 ? savedGst : null),
        unit: line.unit || row.unit,
      };
    });
    next = { ...next, items: enriched };
    const firstItem = enriched[0];
    const firstRow = firstItem?.name ? findStockRow(firstItem.name, rows) : null;
    if (firstRow?.hsn && !next.hsn) {
      next = { ...next, hsn: firstRow.hsn, hsnConfirmed: true };
      const rowGst = firstRow.gstRate;
      if (next.gstRate === null && rowGst && rowGst > 0) next.gstRate = Number(rowGst);
    }
  }
  return next;
}

/** One line per draft fact that is already settled, so the question never asks for it again. */
function knownDraftFacts(draft: EntryDraft): string {
  const item = draft.items?.length === 1 ? draft.items[0]! : null;
  const multi =
    (draft.items?.length ?? 0) > 1
      ? "items=" +
        draft
          .items!.map((l) => l.name + (l.qty ? ":" + l.qty + (l.unit ? l.unit : "") : "") + (l.rate ? "@" + l.rate : ""))
          .join("|")
      : "";
  return [
    draft.kind ? "type=" + draft.kind : "",
    draft.party ? "party=" + draft.party : "",
    multi || (item?.name ? "item=" + item.name : ""),
    !multi && item?.qty ? "qty=" + item.qty + (item.unit ? " " + item.unit : "") : "",
    !multi && item?.rate ? "rate=" + item.rate : "",
    draft.amount ? "amount=" + draft.amount : "",
    draft.gstRate !== null && draft.gstRate !== undefined ? "gst=" + draft.gstRate + "%" : "",
    draft.hsn ? "hsn=" + draft.hsn : "",
    draft.mode ? "payment=" + draft.mode : "",
    draft.purchasePurpose ? "purpose=" + draft.purchasePurpose : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Hands the chosen question to Claude for wording only. Falls back to the deterministic
 * sentence whenever live AI is off, the call fails, or the rewrite drops an option.
 */
async function naturalQuestionText(client: CustomerClient, draft: EntryDraft, question: { field: AskField; text: string }, preface: string): Promise<string> {
  if (!liveAiConfigured() || STRUCTURED_ASK_FIELDS.has(question.field)) return question.text;
  const recent = await prisma.message.findMany({
    where: { clientId: threadOf(client) },
    select: { direction: true, body: true },
    orderBy: { createdAt: "desc" },
    take: 6,
  });
  const history = recent
    .reverse()
    .map((m) => ({ from: m.direction === "INBOUND" ? ("customer" as const) : ("bot" as const), text: m.body || "" }))
    .filter((h) => h.text);
  return wordQuestion({
    fallback: question.text,
    field: question.field,
    guidance: ruleFor(draft.kind)?.guidance ?? "",
    known: knownDraftFacts(draft),
    userMessage: preface || draft.raw || "",
    history,
  });
}

/** Questions whose text carries buttons or a numbered option list stay exactly as written. */
const STRUCTURED_ASK_FIELDS = new Set<AskField>([
  "hsnUnknown",
  "hsnCategory",
  "hsnConfirm",
  "partyChoice",
  "purchaseSummary",
  "purchaseStock",
  "purchasePayment",
  "purchaseGstin",
  "purchaseEdit",
  "purchaseQty",
  "purchaseMode",
  "purchaseGstinEnter",
]);

/** Asks the next missing thing, finds the customer's existing party, or shows the summary and waits for haan. */
async function ask(client: CustomerClient, intakeId: string, draft: EntryDraft, preface = "") {
  if (draft.kind === "purchase" && (draft.purchasePurpose === undefined || draft.purchasePurpose === "")) {
    // Drafts started outside the live turn (photo / PDF bills, clarify) still follow the resale vs fixed asset rule.
    const rows = await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { name: true, aliases: true }, take: 200 });
    const resolved = resolvePurchasePurpose({ kind: "purchase", itemName: draft.items?.[0]?.name ?? null, text: draft.raw || "", knownItems: rows.flatMap((i) => [i.name, ...i.aliases]) });
    if (resolved) draft = { ...draft, purchasePurpose: resolved };
    else if (draft.purchasePurpose === undefined) draft = { ...draft, purchasePurpose: "resale" };
  }
  let enrichedDraft = draft;
  if (draft.party && draft.mode === "Bank" && !draft.bankName) {
    const learned = await loadPartyDefault(client.id, draft.party);
    if (learned?.defaultBank) enrichedDraft = { ...draft, bankName: learned.defaultBank };
  }
  // Anything the business records already hold is filled in before deciding what to ask.
  enrichedDraft = await applySavedItemTax(client, enrichedDraft);
  const parties = await listParties(client);
  const matched = applyPartyMatchToDraft(enrichedDraft, parties);
  draft = matched.draft;
  const question = matched.needsChoice
    ? { field: "partyChoice" as AskField, text: partyChoiceText(draft) }
    : nextQuestion(draft);
  const next: EntryDraft = { ...draft, asking: question?.field ?? "" };
  if (question?.field === "partyMode" || question?.field === "party") next.partyAsked = true;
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
        const alloc = allocateBillsFifo(t.total, pendingBills, next.reference);
        billAdjustment = alloc.summaryText;
        if (!next.items?.length && alloc.allocations[0]?.voucherNumber) {
          const matchedBill = await prisma.voucherDraft.findFirst({
            where: { clientId: client.id, voucherNumber: alloc.allocations[0].voucherNumber },
            include: { lines: true },
          });
          if (matchedBill?.lines?.length) {
            next.items = matchedBill.lines.map((l) => ({
              name: l.description,
              modelName: l.modelName || undefined,
              hsn: l.hsn || undefined,
              qty: l.quantity ? Number(l.quantity) : null,
              unit: "",
              rate: l.rate ? Number(l.rate) : null,
              gstRate: l.gstRate ? Number(l.gstRate) : null,
              amount: l.amount ? Number(l.amount) : null,
            }));
          }
        }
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
  if (!question && next.kind === "purchase") {
    const prepared = preparePurchaseConfirm(next, intakeId);
    await prisma.intake.update({
      where: { id: intakeId },
      data: { parsed: prepared.draft, status: "CONFIRM", missingField: prepared.draft.asking, expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    const warn = [duplicateWarning, extraWarnings.trim()].filter(Boolean).join("\n");
    const fullText = (preface ? preface + "\n\n" : "") + prepared.text + (warn ? "\n" + warn : "");
    await botReplyWithButtons(client, fullText, prepared.buttons, { important: false, footer: "Button dabayein" });
    return;
  }
  const plainText = question
    ? question.text
    : confirmationText(next, {
        ownGstin: client.gstin ?? "",
        ownState: client.businessState ?? "",
        billAdjustment,
        duplicateWarning,
        doubleEntry: doubleEntryPreview,
      }) + extraWarnings + "\n💡 Dr/Cr samajhne ke liye 'kyun' likhein.";
  // The rules above decided which field to ask about. Claude only rewords that one
  // sentence so it reads naturally and reacts to what the user just said. The summary is
  // never reworded: it carries the amounts the user is about to approve.
  const text = question ? await naturalQuestionText(client, next, question, preface) : plainText;
  // Some callers pass a preface that already contains the question, which sent the same
  // text twice in one message. Never repeat it.
  const alreadySaid = Boolean(preface.trim()) && preface.includes(text.trim());
  const fullText = !preface.trim() ? text : alreadySaid ? preface : preface + "\n\n" + text;
  if (!question) {
    await botReplyWithButtons(
      client,
      fullText,
      [
        { id: "confirm_draft:" + intakeId, title: "Haan, Save karein" },
        { id: "edit_draft:" + intakeId, title: "Edit" },
        { id: "why_draft:" + intakeId, title: "Kyun?" },
        { id: "cancel_draft:" + intakeId, title: "Cancel" },
      ],
      { important: false, footer: "Button dabayein ya haan / edit / kyun / cancel likhein" },
    );
    return;
  }
  if (question.field === "hsnUnknown") {
    await botReplyWithButtons(client, fullText, [...HSN_BUTTONS], { important: false, footer: "Button dabayein ya option likhein" });
    return;
  }
  if (question.field === "partyChoice") {
    await botReplyWithButtons(client, fullText, partyChoiceButtons(intakeId, next.partyChoices), {
      important: false,
      footer: "Number likhiye ya button dabayein",
    });
    return;
  }
  await botReply(client, fullText, false);
}

/** Starts an entry that was read from a photo, PDF or sheet: asks what is missing, else shows the summary. */
export async function startDraftEntry(workspaceId: string, clientId: string, draft: EntryDraft, preface: string): Promise<void> {
  const client = await loadClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: "ASKING" }, data: { status: "CANCELLED" } });
  const created = await prisma.intake.create({
    data: { workspaceId: client.workspaceId, clientId: threadOf(client), raw: draft.raw.slice(0, 500), parsed: draft, status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) },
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
  const gstin = draft.gstin === "UNREGISTERED" ? "" : draft.gstin;
  if (draft.partyStatus === "new") {
    await prisma.party.create({
      data: { workspaceId: client.workspaceId, clientId: client.id, name: draft.party, gstin, phone: draft.phone, state: gstin ? gstin.slice(0, 2) : "" },
    });
    return draft.party;
  }
  const found = chosen ? { kind: "existing" as const, party: chosen } : matchParty(parties, { name: draft.party, gstin: draft.gstin, phone: draft.phone });
  if (found.kind === "choose") {
    return draft.party;
  }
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

async function handlePurchaseConfirmReply(
  client: CustomerClient,
  intakeId: string,
  draft: EntryDraft,
  body: string,
  waMessageId: string | undefined,
  userRole: WhatsAppRoleValue,
): Promise<boolean> {
  if (draft.kind !== "purchase") return false;
  const working = inPurchaseConfirmFlow(draft) ? draft : preparePurchaseConfirm(draft, intakeId).draft;
  const turn = applyPurchaseConfirmTurn(working, body, intakeId);
  if (!turn.handled) return false;
  if ("cancel" in turn && turn.cancel) {
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, purchase cancel kar di. Kuch save nahi hua.", false);
    return true;
  }
  if ("save" in turn && turn.save) {
    await prisma.intake.update({ where: { id: intakeId }, data: { parsed: turn.draft, status: "CONFIRM", missingField: "", expiresAt: new Date(Date.now() + INTAKE_MS) } });
    await saveEntry(client, intakeId, turn.draft, waMessageId, userRole);
    return true;
  }
  if ("text" in turn) {
    await prisma.intake.update({
      where: { id: intakeId },
      data: { parsed: turn.draft, status: "CONFIRM", missingField: turn.draft.asking, expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    if (turn.buttons.length) {
      await botReplyWithButtons(client, turn.text, turn.buttons, { important: false, footer: "Button dabayein" });
    } else {
      await botReply(client, turn.text, false);
    }
    return true;
  }
  return false;
}

/**
 * One voucher per draft. Scoped to the intake so a genuine second transaction with the same
 * party, amount and date is never blocked; look-alike entries are surfaced to the user by the
 * POSSIBLE_DUPLICATE invariant at confirm time instead.
 */
function draftDedupeKey(kind: string, intakeId: string): string {
  return postingKey([kind, intakeId]);
}

/**
 * Writes the voucher, closes the draft and records the audit row in one transaction, so a
 * committed entry can never be left without its audit trail or with its draft still open.
 * Returns null when this draft already produced a voucher: the unique [workspaceId,
 * dedupeKey] index makes a repeated "haan" or a redelivered webhook lose that race in the
 * database rather than in application code.
 */
async function postVoucherAtomically(
  voucherArgs: Parameters<typeof prisma.voucherDraft.create>[0],
  intakeId: string | undefined,
  audit: Omit<AuditLogInput, "voucherId">,
): Promise<{ id: string } | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      const voucher = await tx.voucherDraft.create(voucherArgs);
      if (intakeId) {
        await tx.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
      }
      await recordAuditLog({ ...audit, voucherId: voucher.id }, tx);
      return { id: voucher.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * Runs the deterministic invariant checks against the entry that is actually about to be
 * written, rather than against a stand-in built for the confirmation summary. Errors block
 * the save; warnings have already been shown with that summary.
 */
async function blockingInvariantError(client: CustomerClient, result: DoubleEntryResult, party: string, voucherDate: string): Promise<string | null> {
  const ws = await prisma.workspace.findUnique({ where: { id: client.workspaceId }, select: { periodLockedBefore: true } });
  const report = validateVoucherInvariants({ result, party, voucherDate, lockedThroughDate: ws?.periodLockedBefore ?? "" });
  return report.errors.length ? report.errors.map((e) => e.message).join("\n") : null;
}

const ALREADY_SAVED_TEXT = "Ye entry pehle hi save ho chuki hai, dobara nahi hui.";

const GUARD_KIND: Record<string, string> = {
  sale: "SALES",
  purchase: "PURCHASE",
  payment: "PAYMENT",
  receipt: "RECEIPT",
  contra: "CONTRA",
  credit_note: "CREDIT_NOTE",
  debit_note: "DEBIT_NOTE",
  journal: "JOURNAL",
};

/**
 * Runs the money guards on a confirmed draft. When they hold it for someone
 * else, the draft is parked as a write intent, the approvers are told, and
 * the sender is told it is waiting. Returns true when the entry was held.
 */
async function holdIfGuarded(client: CustomerClient, intakeId: string, draft: EntryDraft, userRole: WhatsAppRoleValue, waMessageId?: string): Promise<boolean> {
  const actor = { via: "whatsapp" as const, role: userRole };
  const total = totals(draft).total;
  const kind = draft.kind === "payment" && matchExpenseHead(draft.party) ? "EXPENSE" : GUARD_KIND[draft.kind] ?? draft.kind.toUpperCase();
  const entry = { kind, party: draft.party, amountPaise: toPaise(total), date: draft.date, invoiceNo: draft.invoiceNo || undefined };
  const { hits } = await dryRunGuards(client.id, entry);
  if (!needsApproval(actor, hits)) return false;
  const summary = [
    (GUARD_KIND[draft.kind] ?? draft.kind).replace("_", " ") + " · " + (draft.party || "—"),
    "Amount: ₹" + total.toLocaleString("en-IN", { maximumFractionDigits: 2 }) + (draft.gstRate ? " (GST " + draft.gstRate + "%)" : ""),
    "Date: " + draft.date + (draft.invoiceNo ? " · No: " + draft.invoiceNo : "") + (draft.mode ? " · " + draft.mode : ""),
  ].join("\n");
  const { intent, created } = await holdForApproval({
    workspaceId: client.workspaceId,
    clientId: client.id,
    idempotencyKey: "intake:" + intakeId,
    action: GUARD_KIND[draft.kind] ?? draft.kind.toUpperCase(),
    summary,
    entry,
    payload: { draft, intakeId, waMessageId: waMessageId ?? null } as unknown as Prisma.InputJsonValue,
    hits,
    intakeId,
    waMessageId,
    requestedBy: { phone: client.phone, name: client.senderName, role: userRole },
  });
  await prisma.intake.updateMany({ where: { id: intakeId, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "REVIEW" } });
  if (!created) {
    await botReply(client, "⏳ Ye entry pehle hi approval ke liye bheji ja chuki hai (#" + intent.seq + ", " + intent.status.toLowerCase() + ").", false);
    return true;
  }
  const told = await notifyApprovers(intent);
  await botReply(
    client,
    [
      "⏳ Entry abhi save nahi hui — approval ke liye bheji gayi hai (#" + intent.seq + ").",
      ...hits.map((hit) => "• " + hit.message),
      told > 0 ? "Owner/Accountant ko WhatsApp par bhej diya hai. Approve hote hi save ho jayegi aur aapko message aayega." : "Ye desk ke Approvals me dikhegi. Approve hote hi save ho jayegi.",
    ].join("\n"),
  );
  return true;
}

/** Writes an approved entry to the books, with the approver's authority. */
export async function applyEntryIntent(intent: WriteIntent): Promise<{ voucherId: string | null }> {
  const payload = intent.payload as unknown as { draft: EntryDraft; intakeId: string; waMessageId?: string | null };
  const client = await loadClient(intent.workspaceId, intent.clientId);
  if (!client || !payload?.draft || !payload.intakeId) throw new Error("The saved entry could not be read.");
  const startedAt = new Date();
  await prisma.intake.updateMany({ where: { id: payload.intakeId, status: "REVIEW" }, data: { status: "CONFIRM", expiresAt: new Date(Date.now() + INTAKE_MS) } });
  // The save replies in the requester's chat, so it must not be folded into
  // the approver's reply when the approval came in on WhatsApp.
  await outsideCollection(() =>
    withAiUsageContext({ workspaceId: intent.workspaceId, clientId: intent.clientId }, () =>
      saveEntry(client, payload.intakeId, payload.draft, payload.waMessageId ?? undefined, "OWNER", { intentId: intent.id }),
    ),
  );
  const intake = await prisma.intake.findUnique({ where: { id: payload.intakeId }, select: { status: true } });
  if (intake?.status !== "POSTED") {
    await prisma.intake.updateMany({ where: { id: payload.intakeId, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "REVIEW" } });
    throw new Error("The entry was not saved. The reason was sent in the requester's chat.");
  }
  const voucher = await prisma.voucherDraft.findFirst({ where: { clientId: client.id, createdAt: { gte: startedAt } }, orderBy: { createdAt: "asc" }, select: { id: true } });
  return { voucherId: voucher?.id ?? null };
}

/**
 * Payment reminders from WhatsApp. "reminders" lists who would be reminded
 * and stores the list; nothing goes out until "send reminders <number>".
 */
async function handleCollectionCommand(client: CustomerClient, command: CollectionCommand, userRole: WhatsAppRoleValue): Promise<void> {
  if (!can({ via: "whatsapp", role: userRole }, "entry.approve")) {
    await botReply(client, "🔒 Payment reminders sirf Owner ya Accountant bhej sakte hain.", false);
    return;
  }
  const money = (paise: number | bigint) => "₹" + (Number(paise) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  try {
    if (command.action === "prepare") {
      const batch = await prepareBatch(client.workspaceId, client.id, client.senderName);
      const skipped = batch.skipped.slice(0, 6).map((row) => "• " + row.party + " — " + row.reason);
      if (batch.reminders.length === 0) {
        await botReply(client, ["Abhi kisi ko reminder bhejne layak nahi hai.", ...(skipped.length ? ["", "Kyun nahi:", ...skipped] : []), "", "Reminder sirf un parties ko jaata hai jinhone WhatsApp reminder ke liye haan kaha ho (desk par Collections me on karein)."].join("\n"), false);
        return;
      }
      await botReply(
        client,
        [
          "📨 Payment reminders #" + batch.seq + " — " + batch.reminders.length + " parties, total " + money(batch.totalPaise),
          ...batch.reminders.slice(0, 15).map((row) => "• " + row.partyName + " — " + money(row.amountPaise) + " (" + row.daysOverdue + " din)"),
          ...(batch.reminders.length > 15 ? ["… aur " + (batch.reminders.length - 15)] : []),
          ...(skipped.length ? ["", "Inhe nahi jayega:", ...skipped] : []),
          "",
          "Abhi kuch nahi bheja. Bhejne ke liye: *send reminders " + batch.seq + "*",
          "Chhodne ke liye: *cancel reminders " + batch.seq + "*",
        ].join("\n"),
        false,
      );
      return;
    }
    if (command.action === "cancel") {
      const done = await cancelBatch(client.workspaceId, { seq: command.seq }, client.senderName, [client.id]);
      await botReply(client, done ? "Theek hai, reminders #" + command.seq + " cancel. Kuch nahi bheja." : "#" + command.seq + " pehle hi bheja ya cancel ho chuka hai.", false);
      return;
    }
    const result = await sendBatch(client.workspaceId, { seq: command.seq }, client.senderName, [client.id]);
    await botReply(client, "✅ Reminders #" + result.seq + ": " + result.sent + " bheje" + (result.skipped ? ", " + result.skipped + " chhode (ab due nahi / mana kiya)" : "") + (result.failed ? ", " + result.failed + " fail hue" : "") + ".", false);
  } catch (error) {
    await botReply(client, error instanceof ChatError ? error.message : "Reminders abhi nahi ho paye. Thodi der baad dobara try karein.", false);
    if (!(error instanceof ChatError)) throw error;
  }
}

/** Handles "approve 42", "reject 42 reason", the approval buttons and "pending approvals". */
async function handleApprovalCommand(client: CustomerClient, command: ApprovalCommand, userRole: WhatsAppRoleValue): Promise<void> {
  const actor = { via: "whatsapp" as const, role: userRole };
  if (!can(actor, "entry.approve")) {
    await botReply(client, "🔒 Approve ya reject sirf Owner ya Accountant kar sakte hain.", false);
    return;
  }
  if (command.action === "list") {
    const pending = await listIntents(client.workspaceId, { status: "pending", take: 10 });
    if (!pending.length) {
      await botReply(client, "✅ Koi approval pending nahi hai.", false);
      return;
    }
    await botReply(
      client,
      ["Pending approvals (" + pending.length + "):", ...pending.map((row) => "#" + row.seq + " · " + row.action + " · " + (row.party || "—") + " · ₹" + Number(row.amount).toLocaleString("en-IN") + " · " + row.requestedBy + (row.status === "FAILED" ? " (failed)" : "")), "", "Reply: approve <number>  ya  reject <number> <reason>"].join("\n"),
      false,
    );
    return;
  }
  const result = await decideIntent({
    workspaceId: client.workspaceId,
    seq: command.seq,
    decision: command.action,
    note: command.note,
    by: { actor, phone: client.phone, name: client.senderName },
    apply: applyEntryIntent,
  });
  if (!result.ok) {
    await botReply(client, (result.reason === "apply_failed" ? "⚠️ " : "") + result.message, false);
    return;
  }
  const intent = result.intent;
  if (intent.status === "REJECTED") {
    await botReply(client, "❌ #" + intent.seq + " reject kar diya. Entry save nahi hui.", false);
    await tellRequester(intent, "❌ Aapki entry #" + intent.seq + " (" + intent.action + " · " + (intent.party || "—") + ") reject hui" + (intent.decisionNote ? ": " + intent.decisionNote : ".") + " Kuch save nahi hua.");
    return;
  }
  await botReply(client, "✅ #" + intent.seq + " approve ho gaya aur books me save ho gaya.", false);
  await tellRequester(intent, "✅ Aapki entry #" + intent.seq + " " + (client.senderName || "Owner") + " ne approve kar di.");
}

async function saveEntry(client: CustomerClient, intakeId: string, draft: EntryDraft, waMessageId?: string, userRole: WhatsAppRoleValue = "OWNER", approved?: { intentId: string }) {
  if (draft.partyChoices.length || draft.asking === "partyChoice") {
    await ask(client, intakeId, draft);
    return;
  }
  if (draft.kind === "purchase" && !purchaseReadyToSave(draft)) {
    await ask(client, intakeId, draft);
    return;
  }
  // An entry that trips a money guard waits for an approver instead of being
  // refused. Once approved it comes back through here with `approved` set.
  if (!approved && (await holdIfGuarded(client, intakeId, draft, userRole, waMessageId))) {
    return;
  }
  const guard = await checkWorkspaceWriteGuard(client.workspaceId, draft.date);
  if (!guard.allowed) {
    await botReply(client, guard.reason || "Entry save nahi hui, kuch nahi badla.", false);
    return;
  }
  const mode = draft.kind === "purchase" && draft.skipPaymentEntry ? "Credit" : draft.mode || defaultMode(draft.kind);
  const t = totals(draft);
  if (draft.kind === "contra") {
    const fromAcc = draft.fromAccount || "Cash";
    const toAcc = draft.toAccount || "Bank Account";
    const de = buildDoubleEntry({ kind: "CONTRA", fromAccount: fromAcc, toAccount: toAcc, amount: t.total });
    const invalid = await blockingInvariantError(client, de, toAcc, draft.date);
    if (invalid) {
      await botReply(client, invalid, false);
      return;
    }
    const number = await issueVoucherNumber(client.id, "CONTRA", "CNT-");
    const voucher = await postVoucherAtomically({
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
        dedupeKey: draftDedupeKey("CONTRA", intakeId),
        source: "WHATSAPP",
        status: "PUSHED",
        waMessageId: waMessageId ?? null,
        ledgerEntries: de.entries,
        narration: draft.narration || draft.raw.slice(0, 240),
        lines: { create: [{ description: "Contra: " + fromAcc + " -> " + toAcc, amount: t.total.toFixed(2) }] },
      },
    }, intakeId, {
      workspaceId: client.workspaceId,
      clientId: client.id,
      actor: client.name || client.phone,
      action: "CREATE_CONTRA",
      voucherNumber: number,
      waMessageId: waMessageId ?? null,
      rawMessage: draft.raw,
      payload: { fromAcc, toAcc, amount: t.total, entries: de.entries },
    });
    if (!voucher) {
      await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
      await botReply(client, ALREADY_SAVED_TEXT, false);
      return;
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
    const invalid = await blockingInvariantError(client, de, party, draft.date);
    if (invalid) {
      await botReply(client, invalid, false);
      return;
    }
    const number = await issueVoucherNumber(client.id, kind, kind === "CREDIT_NOTE" ? "CN-" : "DN-");
    const voucher = await postVoucherAtomically({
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
        dedupeKey: draftDedupeKey(kind, intakeId),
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
    }, intakeId, {
      workspaceId: client.workspaceId,
      clientId: client.id,
      actor: client.name || client.phone,
      action: "CREATE_" + kind,
      voucherNumber: number,
      waMessageId: waMessageId ?? null,
      rawMessage: draft.raw,
      payload: { party, amount: de.gst?.total ?? t.total, reference: draft.reference, entries: de.entries },
    });
    if (!voucher) {
      await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
      await botReply(client, ALREADY_SAVED_TEXT, false);
      return;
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
    await botReply(client, "✅ " + (kind === "CREDIT_NOTE" ? "Credit Note" : "Debit Note") + " " + number + " ban gaya: " + party + ", Rs " + (de.gst?.total ?? t.total).toLocaleString("en-IN") + (draft.reference ? " (Ref: " + draft.reference + ")" : "") + ".\nDr/Cr: " + formatDoubleEntryLines(de.entries));
    return;
  }
  if (draft.kind === "journal") {
    if (!draft.journalLines || draft.journalLines.length < 2) {
      await botReply(client, "Journal entry ke liye kam se kam ek Debit aur ek Credit ledger line chahiye.", false);
      return;
    }
    const de = buildDoubleEntry({ kind: "JOURNAL", lines: draft.journalLines });
    const invalid = await blockingInvariantError(client, de, draft.journalLines[0].ledger, draft.date);
    if (invalid) {
      await botReply(client, invalid, false);
      return;
    }
    const number = await issueVoucherNumber(client.id, "JOURNAL", "JRN-");
    const voucher = await postVoucherAtomically({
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
        dedupeKey: draftDedupeKey("JOURNAL", intakeId),
        waMessageId: waMessageId ?? null,
        ledgerEntries: de.entries,
        source: "WHATSAPP",
        status: "PUSHED",
        narration: draft.narration || draft.raw.slice(0, 240),
        lines: { create: de.entries.map((e) => ({ description: e.side + " " + e.ledger, amount: e.amount.toFixed(2) })) },
      },
    }, intakeId, {
      workspaceId: client.workspaceId,
      clientId: client.id,
      actor: client.name || client.phone,
      action: "CREATE_JOURNAL",
      voucherNumber: number,
      waMessageId: waMessageId ?? null,
      rawMessage: draft.raw,
      payload: { entries: de.entries },
    });
    if (!voucher) {
      await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED" } });
      await botReply(client, ALREADY_SAVED_TEXT, false);
      return;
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
    await botReply(client, "✅ Journal " + number + " save ho gaya (Rs " + de.totalDebit.toLocaleString("en-IN") + ").\nDr/Cr: " + formatDoubleEntryLines(de.entries));
    return;
  }
  const party = await ensureParty(client, draft);
  if (draft.kind === "payment" || draft.kind === "receipt") {
    await saveLedger(
      client,
      { kind: draft.kind === "payment" ? "PAYMENT" : "RECEIPT", party, amount: t.total.toFixed(2), mode: mode === "Credit" ? "" : mode, date: draft.date },
      draft.raw || "WhatsApp entry",
      { bankName: draft.bankName, reference: draft.reference, waMessageId, items: draft.items, intakeId },
    );
    return;
  }
  const kind = draft.kind === "purchase" ? "PURCHASE" : "SALES";
  const legacy: IntakeDraft = {
    ...emptyDraft(),
    party,
    gstin: draft.gstin || "UNREGISTERED",
    partyKnown: true,
    date: draft.date,
    amount: t.total.toFixed(2),
    gstRate: String(draft.gstRate ?? 0),
    invoiceNo: draft.invoiceNo || (await issueVoucherNumber(client.id, kind, kind === "PURCHASE" ? "PUR-" : "SAL-")),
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
    settle: !draft.skipPaymentEntry && paidNow > 0 ? { amount: paidNow, mode: draft.mode === "Bank" ? "Bank" : "Cash" } : undefined,
    fixedAssetLedger: draft.kind === "purchase" && draft.purchasePurpose === "fixed_asset" ? fixedAssetLedger(draft.items?.[0]?.name, draft.raw) : undefined,
    skipStock: Boolean(draft.skipStockUpdate),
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
  "daybook", "cash_balance", "bank_balance", "party_ledger", "receivables", "payables", "stock", "profit_loss", "balance_sheet", "trial_balance", "gst_summary",
]);

const FINANCIAL_REPORTS = new Set(["profit_loss", "balance_sheet", "trial_balance"]);

/** The refusal text when this role may not see this report, or null when it may. */
function reportDenied(userRole: WhatsAppRoleValue, kind: string): string | null {
  if (FINANCIAL_REPORTS.has(kind)) {
    const perm = checkRbacPermission(userRole, "view_pnl_cashflow");
    return perm.allowed ? null : perm.reason || "🔒 Ye report sirf Owner ya Accountant dekh sakte hain.";
  }
  if (kind === "gst_summary") {
    const perm = checkRbacPermission(userRole, "view_reports_gst");
    return perm.allowed ? null : perm.reason || "🔒 GST report sirf Owner ya Accountant dekh sakte hain.";
  }
  return null;
}

/** Intents the rule-based path handles end to end and the AI turn does not. */
const RULE_OWNED_INTENTS = new Set(["cancel_last_entry", "add_client", "send_reminder"]);
const RULE_OWNED_REPORTS = new Set(["profit_loss", "balance_sheet", "trial_balance", "gst_summary"]);

/**
 * True when a message is a plain command the rules already handle fully
 * (undo, add a party, send a reminder, the financial reports). Those go
 * straight to the rules in every mode, so they work the same with or
 * without the AI and cost nothing to understand.
 */
function ruleOwnsMessage(body: string): boolean {
  const extraction = ruleExtract(body, { draft: null, history: [], now: new Date() });
  return RULE_OWNED_INTENTS.has(extraction.intent) || (extraction.intent === "report" && RULE_OWNED_REPORTS.has(extraction.report_kind ?? ""));
}

async function sendReport(client: CustomerClient, body: string, extraction: Extraction, userRole: WhatsAppRoleValue = "OWNER") {
  if (extraction.report_kind && NEW_REPORTS.has(extraction.report_kind as AccountingReportKind)) {
    const denied = reportDenied(userRole, extraction.report_kind);
    if (denied) {
      await botReply(client, denied, false);
      return;
    }
    const out = await generateAccountingReport({
      clientId: client.id,
      kind: extraction.report_kind as AccountingReportKind,
      text: body,
      party: extraction.party,
      role: userRole === "STAFF" ? "staff" : userRole === "ACCOUNTANT" ? "accountant" : "owner",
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
type PartyAddDraft = { partyAdd: true; details: PartyDetails; overwrite: boolean };

function readPartyAdd(value: unknown): PartyAddDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const draft = value as Partial<PartyAddDraft>;
  return draft.partyAdd === true && draft.details && typeof draft.details.name === "string" ? (draft as PartyAddDraft) : null;
}

/**
 * Shows the party that is about to be added and waits for a yes. Like every
 * other entry, a party is never written to the books on the first message.
 */
async function proposeParty(client: CustomerClient, details: PartyDetails, overwrite: boolean, raw: string) {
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
  } else {
    // A GSTIN was typed but could not be read as one: say so, rather than
    // saving the party without it and leaving the user thinking it is on file.
    const typed = raw.match(/\bgst(?:in)?(?:\s*(?:no|number))?\b[\s:#-]*([A-Za-z0-9]{4,20})\b/i)?.[1];
    if (typed && !/^unregistered$/i.test(typed)) {
      await botReply(client, "GSTIN galat lag raha hai (" + typed.toUpperCase() + "). GSTIN 15 character ka hota hai, jaise 22AAAAA0000A1Z5. Sahi GSTIN ke saath dobara bhejiye, ya bina GSTIN ke.", false);
      return;
    }
  }
  await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
  const intake = await prisma.intake.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: threadOf(client),
      raw: raw.slice(0, 500),
      parsed: { partyAdd: true, details, overwrite } as unknown as Prisma.InputJsonValue,
      status: "CONFIRM",
      expiresAt: new Date(Date.now() + INTAKE_MS),
    },
  });
  const card = [
    "👤 *Party — check karein*",
    "",
    "Naam: " + details.name,
    details.gstin ? "GSTIN: " + details.gstin : "",
    details.phone ? "Phone: " + formatPhone(details.phone) : "",
    details.email ? "Email: " + details.email : "",
    "",
    "*✅ Save karne ke liye haan likhiye.*",
    "*❌ Chhodna ho to cancel likhiye.*",
  ].filter((line, index, all) => line !== "" || (index > 0 && all[index - 1] !== "")).join("\n");
  await botReplyWithButtons(client, card, [
    { id: "party_add_yes:" + intake.id, title: "Haan, Save karein" },
    { id: "party_add_no:" + intake.id, title: "Cancel" },
  ], { important: false });
}

/**
 * Answers to an open "add party" card. Returns true when the message was
 * that answer. Any other message drops the card and is handled normally.
 */
async function handlePartyAddReply(client: CustomerClient, intake: { id: string; parsed: unknown }, body: string): Promise<boolean> {
  const pending = readPartyAdd(intake.parsed);
  if (!pending) return false;
  const button = /^party_add_(yes|no):/.exec(body.trim())?.[1];
  const control = button ?? exactControl(body) ?? (isAffirmativeConfirm(body) ? "yes" : isNegativeCancel(body) ? "no" : null);
  if (control === "yes") {
    const claimed = await prisma.intake.updateMany({ where: { id: intake.id, status: "CONFIRM" }, data: { status: "POSTED" } });
    if (claimed.count === 0) {
      await botReply(client, "Ye party pehle hi save ya cancel ho chuki hai.", false);
      return true;
    }
    await saveParty(client, pending.details, pending.overwrite);
    return true;
  }
  await prisma.intake.updateMany({ where: { id: intake.id, status: "CONFIRM" }, data: { status: "CANCELLED" } });
  if (control === "no") {
    await botReply(client, "Theek hai, party save nahi ki.", false);
    return true;
  }
  return false;
}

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
  extra: { bankName?: string; reference?: string; waMessageId?: string; items?: EntryDraft["items"]; intakeId?: string } = {},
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
  const number = await issueVoucherNumber(client.id, entry.kind, entry.kind === "PAYMENT" ? "PMT-" : "RCT-");
  let resolvedItems = extra.items?.length ? extra.items : undefined;
  if (!resolvedItems && fifo?.allocations[0]?.voucherNumber) {
    const linkedBill = await prisma.voucherDraft.findFirst({
      where: { clientId: client.id, voucherNumber: fifo.allocations[0].voucherNumber },
      include: { lines: true },
    });
    if (linkedBill?.lines?.length) {
      resolvedItems = linkedBill.lines.map((l) => ({
        name: l.description,
        modelName: l.modelName || undefined,
        hsn: l.hsn || undefined,
        qty: l.quantity ? Number(l.quantity) : null,
        unit: "",
        rate: l.rate ? Number(l.rate) : null,
        gstRate: l.gstRate ? Number(l.gstRate) : null,
        amount: l.amount ? Number(l.amount) : null,
      }));
    }
  }
  const ledgerLines = resolvedItems?.length
    ? resolvedItems.map((it) => ({
        description: it.name.slice(0, 120),
        modelName: (it.modelName || "").slice(0, 120),
        hsn: (it.hsn || "").slice(0, 16),
        quantity: it.qty ? String(it.qty) : "",
        rate: it.rate ? String(it.rate) : "",
        amount: String(it.amount ?? entry.amount),
        gstRate: it.gstRate !== null && it.gstRate !== undefined ? String(it.gstRate) : "",
      }))
    : [{ description: label + " " + (entry.kind === "PAYMENT" ? "to " : "from ") + party, amount: entry.amount }];
  const invalid = await blockingInvariantError(client, de, party, entry.date);
  if (invalid) {
    await botReply(client, invalid, false);
    return;
  }
  const voucher = await postVoucherAtomically({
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
      dedupeKey: extra.intakeId ? draftDedupeKey(entry.kind, extra.intakeId) : null,
      reference: extra.reference || (fifo?.allocations[0]?.voucherNumber ?? ""),
      waMessageId: extra.waMessageId ?? null,
      ledgerEntries: de.entries,
      source: "WHATSAPP",
      status: "PUSHED",
      narration: raw.slice(0, 240),
      lines: { create: ledgerLines },
    },
  }, extra.intakeId, {
    workspaceId: client.workspaceId,
    clientId: client.id,
    actor: client.name || client.phone,
    action: "CREATE_" + entry.kind,
    voucherNumber: number,
    waMessageId: extra.waMessageId ?? null,
    rawMessage: raw,
    payload: { party, amount: numAmount, mode, entries: de.entries, fifo: fifo?.summaryText },
  });
  if (!voucher) {
    if (extra.intakeId) {
      await prisma.intake.update({ where: { id: extra.intakeId }, data: { status: "POSTED" } });
    }
    await botReply(client, ALREADY_SAVED_TEXT, false);
    return;
  }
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
  const itemNote = resolvedItems?.length
    ? "\nItems: " + resolvedItems.slice(0, 5).map((it) => it.name + (it.modelName ? " (" + it.modelName + ")" : "") + (it.qty ? " " + it.qty + (it.unit ? " " + it.unit : "") : "")).join(", ")
    : "";
  await botReplyWithButtons(
    client,
    "✅ " + label + " save ho gaya: ₹" + entry.amount + " " + direction + " (" + (extra.bankName || mode) + "), " + entry.date + ". No. " + number +
      itemNote +
      (fifo ? "\nAdjust: " + fifo.summaryText : "") +
      (netBalance > 0 ? "\nBaaki bacha: Rs " + remaining.toLocaleString("en-IN") : "") +
      (known ? "" : "\nNayi party list me jod di: " + party) +
      (entry.kind === "RECEIPT" ? "\n💰 " + mode + " +₹" + numAmount.toLocaleString("en-IN") + " — " + party + " se lena kam hua." : "\n💰 " + mode + " −₹" + numAmount.toLocaleString("en-IN") + " — " + party + " ko dena kam hua.") +
      cashWarn,
    [{ id: "send_pdf:" + voucher.id, title: "📄 PDF Bhejo" }],
    { important: true },
  );
}
function example(kind: LedgerEntry["kind"]): string {
  return kind === "PAYMENT" ? "payment 5000 to Sharma Steel cash" : "receipt 3000 from Ramesh Traders upi";
}


const LIVE_RETRY_TEXT = "🙏 Abhi main aapka message theek se samajh nahi paaya. Kripya thodi der baad dobara bhejiye, ya thoda aur detail ke saath likhiye.\n_Kuch bhi save nahi hua hai._";

function emptyStockSpec(): ItemSpec {
  return { name: "", unit: "", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };
}

/**
 * What the understanding layer is told about this business before it reads the message.
 *
 * Item names alone were not enough: without the saved rate, unit and HSN the model could not
 * tell that "20 box" meant twenty boxes of Glass, and it asked for rates the books already
 * held. The accounting notes come from the knowledge base, which previously reached only the
 * tool router and so never informed the call that reads every message.
 */
async function liveBusinessContext(client: CustomerClient, role: WhatsAppRoleValue, message: string): Promise<string> {
  const [parties, items, knowledge] = await Promise.all([
    prisma.party.findMany({ where: { clientId: client.id }, select: { name: true }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.stockItem.findMany({
      where: { clientId: client.id },
      select: { id: true, name: true, modelName: true, unit: true, hsn: true, gstRate: true, salePrice: true, purchasePrice: true, openingStock: true },
      orderBy: { updatedAt: "desc" },
      take: 40,
    }),
    retrieveRagContext(message, { workspaceId: client.workspaceId, limit: 4 }).catch(() => []),
  ]);
  const moved = items.length
    ? new Map(
        (await prisma.stockMovement.groupBy({ by: ["itemId"], where: { itemId: { in: items.map((i) => i.id) } }, _sum: { qty: true } })).map((r) => [
          r.itemId,
          Number(r._sum.qty ?? 0),
        ]),
      )
    : new Map<string, number>();

  const itemLines = items.map((i) => {
    const rate = Number(i.salePrice) || Number(i.purchasePrice) || 0;
    const qty = Number(i.openingStock) + (moved.get(i.id) ?? 0);
    return [
      i.name + (i.modelName ? " " + i.modelName : ""),
      i.unit || "pcs",
      rate > 0 ? "Rs " + rate : "rate not set",
      i.hsn ? "HSN " + i.hsn : "HSN not set",
      Number(i.gstRate) > 0 ? Number(i.gstRate) + "% GST" : "GST not set",
      "stock " + Math.round(qty * 1000) / 1000,
    ].join(" | ");
  });

  return [
    "Business: " + (client.name || "Customer"),
    "User role: " + role,
    "Today: " + new Date().toISOString().slice(0, 10),
    parties.length ? "Known parties: " + parties.map((p) => p.name).join(", ") : "",
    itemLines.length
      ? "Known stock items (name | unit | saved rate | HSN | GST | stock on hand). A unit word like box or bag usually means this item, and a saved rate means you must NOT ask the user for it:\n" +
        itemLines.join("\n")
      : "",
    knowledge.length ? "Accounting notes:\n" + knowledge.map((h, i) => i + 1 + ". " + h.text).join("\n") : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

type StockDraftView = { action: { op: string; spec?: ItemSpec; name?: string }; rateSkipped?: boolean };

function stockRateOf(spec: ItemSpec): number | null {
  return spec.purchasePrice ?? spec.salePrice ?? null;
}

async function writeStockDraft(client: CustomerClient, intakeId: string | null, spec: ItemSpec, raw: string, status: "ASKING" | "CONFIRM", rateSkipped = false): Promise<string> {
  const parsed = JSON.parse(JSON.stringify({ v: "stock", stock: true, action: { op: "add_item", spec }, rateSkipped }));
  const step = stockDraftStep(spec, rateSkipped);
  const missingField = step === "confirm" ? "" : step === "name" ? "item_name" : step === "opening" ? "opening_stock" : step === "unit" ? "unit" : step === "hsn" ? "hsn" : "rate";
  if (intakeId) {
    await prisma.intake.update({ where: { id: intakeId }, data: { parsed, status, missingField, expiresAt: new Date(Date.now() + INTAKE_MS) } });
    return intakeId;
  }
  await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: "ASKING" }, data: { status: "CANCELLED" } });
  const created = await prisma.intake.create({ data: { workspaceId: client.workspaceId, clientId: threadOf(client), raw: raw.slice(0, 500), parsed, status, missingField, expiresAt: new Date(Date.now() + INTAKE_MS) } });
  return created.id;
}

async function showStockDraft(client: CustomerClient, spec: ItemSpec, lead: string, rateSkipped = false, intakeId?: string) {
  const prefix = lead ? lead.trim() + "\n\n" : "";
  const step = stockDraftStep(spec, rateSkipped);
  if (step === "name") {
    await botReply(client, prefix + "📦 *Naya Item Add Karein*\n\nItem ka naam batao — saath mein rate aur stock bhi likh sakte ho.\n_Example: Cement 250 rs 100 bag_", false);
    return;
  }
  if (step === "opening") {
    await botReply(
      client,
      prefix + "👍 Item: *" + spec.name + "*\n\n" + spec.name + " ka *opening stock, unit aur rate* ek saath bata do — jaise: _50 " + (spec.unit || "box") + ", ₹120/" + (spec.unit || "box") + "_.\n" +
        "Abhi stock nahi hai to likhiye: _0 stock_." +
        (spec.unit ? "" : ""),
      false,
    );
    return;
  }
  if (step === "unit") {
    const q = spec.opening === null || spec.opening === undefined ? "" : String(spec.opening) + " ";
    await botReply(client, prefix + "👍 *" + spec.name + "*" + (q ? ": " + q.trim() : "") + ".\n\n" + (q ? q.trim() + " kis unit mein" : spec.name + " kis unit mein") + " ginte ho — pcs, box, kg, bag, litre? Aur rate pata ho to wo bhi likh do (jaise: _box, 120 rs_).", false);
    return;
  }
  if (step === "rate") {
    await botReply(
      client,
      prefix + "👍 *" + spec.name + "*: opening stock " + qtyText(spec.opening ?? 0, spec.unit) + ".\n\nIska *per " + spec.unit + " rate* (cost) kitna hai? Isse opening stock ki value sahi niklegi.\n_Example: 20 rs_" +
        "\n\nRate abhi pata nahi hai to likhiye: _skip_ ya _baad mein_.",
      false,
    );
    return;
  }
  if (step === "hsn") {
    const asked = nextHsnQuestion(specHsnFields(spec), spec.name);
    const text = prefix + (asked?.text || hsnAskText(spec.name));
    if (asked?.field === "hsnUnknown" && intakeId) {
      await botReplyWithButtons(client, text, [...HSN_BUTTONS], { important: false, footer: "Button dabayein ya option likhein" });
      return;
    }
    await botReply(client, text, false);
    return;
  }
  const rate = stockRateOf(spec);
  const qty = spec.opening ?? 0;
  const value = openingStockValue(qty, rate);
  const lines = ["📦 *Naya item*", "Naam: *" + spec.name + "*"];
  if (spec.modelName) lines.push("Model: " + spec.modelName);
  lines.push("Unit: " + spec.unit, "Opening stock: " + qtyText(qty, spec.unit));
  if (rate !== null) lines.push("Rate: " + rupees(rate) + " / " + spec.unit);
  else if (qty > 0) lines.push("Rate: abhi nahi diya (baad mein set kar sakte ho)");
  if (value !== null && qty > 0) lines.push("Stock Value: *" + rupees(value) + "* (" + qtyText(qty, spec.unit) + " × " + rupees(rate ?? 0) + ")");
  if (spec.hsn && spec.hsnConfirmed) lines.push("HSN: " + spec.hsn + " (confirmed)");
  else if (spec.hsnSkipped) lines.push("HSN: abhi skip — GST aur invoice tab tak final nahi");
  if (spec.gstRate !== null && spec.gstRate !== undefined && spec.hsnConfirmed) lines.push("Fixed GST: " + spec.gstRate + "%");
  const cardText = prefix + lines.join("\n") + "\n\nSave karun? *haan* / *cancel*";
  if (intakeId) {
    await botReplyWithButtons(
      client,
      cardText,
      [{ id: "confirm_draft:" + intakeId, title: "Haan, Save karein" }, { id: "cancel_draft:" + intakeId, title: "Cancel" }],
      { important: false, footer: "Button dabayein ya haan / cancel likhein" },
    );
    return;
  }
  await botReply(client, cardText, false);
}

/**
 * Live mode: Claude reads every natural-language message with the open draft and recent conversation
 * and returns structured JSON. No regex natural-language parsing runs here. Only exact control words
 * (haan / cancel / buttons) are handled without AI, and nothing is saved without an explicit haan.
 * Returns false only for a pending reversal confirmation answered with yes, which the existing flow handles.
 */
/** "Kyun?" on a pending confirmation card: plain-language Dr/Cr plus the Goods vs Money impact. */
async function explainDraft(client: CustomerClient, draft: EntryDraft) {
  const t = totals(draft);
  const modeLower: "cash" | "bank" | "credit" = draft.mode === "Bank" ? "bank" : draft.mode === "Cash" ? "cash" : "credit";
  try {
    const kindMap: Record<string, "RECEIPT" | "PAYMENT" | "CONTRA" | "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE"> = {
      receipt: "RECEIPT", payment: "PAYMENT", contra: "CONTRA", sale: "SALES", purchase: "PURCHASE", credit_note: "CREDIT_NOTE", debit_note: "DEBIT_NOTE",
    };
    const mapped = kindMap[draft.kind];
    if (mapped && t.total > 0) {
      const own = client.gstin || client.businessState || "";
      const de = mapped === "CONTRA"
        ? buildDoubleEntry({ kind: "CONTRA", fromAccount: draft.fromAccount || "Cash", toAccount: draft.toAccount || "Bank Account", amount: t.total })
        : mapped === "RECEIPT"
          ? buildDoubleEntry({ kind: "RECEIPT", party: draft.party || "Party", amount: t.total, mode: modeLower === "bank" ? "bank" : "cash", bankName: draft.bankName || undefined })
          : mapped === "PAYMENT"
            ? buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: draft.party || "Party", isExpense: false, amount: t.total, mode: modeLower === "bank" ? "bank" : "cash", bankName: draft.bankName || undefined })
            : mapped === "CREDIT_NOTE" || mapped === "DEBIT_NOTE"
              ? buildDoubleEntry({ kind: mapped, party: draft.party || "Party", amount: t.taxable || t.total, gstRate: draft.gstRate ?? 0, inclusive: false, businessState: own, partyState: draft.gstin || draft.partyState || "" })
              : buildDoubleEntry({ kind: mapped, party: draft.party || "Party", amount: t.taxable || t.total, gstRate: draft.gstRate ?? 0, inclusive: false, mode: modeLower, bankName: draft.bankName || undefined, businessState: own, partyState: draft.gstin || draft.partyState || "", ...(draft.kind === "purchase" && draft.purchasePurpose === "fixed_asset" ? { assetLedger: fixedAssetLedger(draft.items?.[0]?.name, draft.raw) } : {}) });
      const why = explainVoucherInPlainHindi({ result: de, party: draft.party, mode: modeLower, bankName: draft.bankName || undefined });
      const flow = flowImpactLines(draft, t.total);
      await botReply(client, "💡 Kyun (Simple hisaab):\n" + why + (flow.length ? "\n" + flow.join("\n") : "") + "\n\nSave karne ke liye 'haan' likhein, ya 'nahi'.", false);
      return;
    }
  } catch {}
  await botReply(client, "Ye entry save hone par party ka ledger aur Cash/Bank balance update hoga. Save karne ke liye 'haan' likhein, ya 'nahi'.", false);
}

async function handleLiveAiTurn(client: CustomerClient, body: string, waMessageId: string | undefined, role: WhatsAppRoleValue, isVoice: boolean): Promise<boolean | { reroute: string }> {
  // 1. Per-message interactive button actions (bound to specific draftId or voucherId)
  const btn = parseButtonAction(body);
  if (btn) {
    if (btn.kind === "send_pdf") {
      await sendVoucherInvoice(client, btn.id);
      return true;
    }
    const targetIntake = await prisma.intake.findFirst({
      where: { id: btn.id, clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } },
    });
    if (!targetIntake) {
      await botReply(client, "Ye entry pehle hi save ya cancel ho chuki hai.", false);
      return true;
    }
    if (btn.kind === "cancel_draft") {
      await prisma.intake.update({ where: { id: targetIntake.id }, data: { status: "CANCELLED" } });
      await botReply(client, "Theek hai, is entry ko cancel kar diya. Kuch save nahi hua.", false);
      return true;
    }
    const targetStock = isStockIntake(targetIntake.parsed) ? (targetIntake.parsed as StockDraftView) : null;
    const targetMoney = isMoneyIntake(targetIntake.parsed);
    const targetVoucher = !targetStock && !targetMoney ? readEntryDraft(targetIntake.parsed) : null;
    if (btn.kind === "why_draft") {
      if (targetVoucher) await explainDraft(client, targetVoucher);
      else await botReply(client, "Is draft ki Dr/Cr detail available nahi hai.", false);
      return true;
    }
    if (btn.kind === "edit_draft") {
      await botReply(
        client,
        "✏️ Kya badalna hai batao — ek saath likh sakte ho:\n• _party Dream Furniture_\n• _rate 390_\n• _gst 18_\n• _cash / credit / upi_\n• _hsn 9401_\n• _item chair qty 50_\n\nYa seedha likho: _rate 390 karo, cash tha_",
        false,
      );
      return true;
    }
    if (btn.kind === "confirm_draft") {
      if (targetStock) {
        if (targetStock.action.op === "add_item_multi") {
          await handleStockIntake(client, targetIntake, "haan");
          return true;
        }
        if (targetStock.action.op === "add_item" && targetStock.action.spec && stockDraftStep(targetStock.action.spec, Boolean(targetStock.rateSkipped)) !== "confirm") {
          await showStockDraft(client, targetStock.action.spec, "Pehle ye details chahiye.", Boolean(targetStock.rateSkipped), targetIntake.id);
          return true;
        }
        await handleStockIntake(client, targetIntake, "haan");
      } else if (targetMoney) {
        await handleMoneyIntake(client, targetIntake, "haan");
      } else if (targetVoucher) {
        if (targetVoucher.kind === "purchase") {
          if (await handlePurchaseConfirmReply(client, targetIntake.id, targetVoucher, body, waMessageId, role)) return true;
          await ask(client, targetIntake.id, targetVoucher);
          return true;
        }
        if (targetIntake.status === "CONFIRM" && !nextQuestion(targetVoucher)) await saveEntry(client, targetIntake.id, targetVoucher, waMessageId, role);
        else await ask(client, targetIntake.id, targetVoucher);
      } else {
        await botReply(client, "Save karne ke liye draft poora nahi hai.", false);
      }
      return true;
    }
    if (targetVoucher && targetVoucher.kind === "purchase") {
      if (await handlePurchaseConfirmReply(client, targetIntake.id, targetVoucher, body, waMessageId, role)) return true;
    }
  }
  // 2. Direct PDF requests ("pdf bhejo", "SAL-0009 ka pdf") bypass Claude so a real PDF is sent immediately
  if (isPdfRequest(body)) {
    await handlePdfRequest(client, body);
    return true;
  }
  const intake = await openIntake(threadOf(client));
  const cancelConfirm = intake ? readCancelConfirm(intake.parsed) : null;
  const stock = intake && isStockIntake(intake.parsed) ? (intake.parsed as StockDraftView) : null;
  const voucher = intake && !stock && !cancelConfirm ? readEntryDraft(intake.parsed) : null;
  const money = Boolean(intake && isMoneyIntake(intake.parsed));
  const stockMultiOpen = Boolean(stock && stock.action.op === "add_item_multi");
  const control = exactControl(body);

  if (intake && stock?.action.op === "add_item_multi") {
    await handleStockIntake(client, intake, body);
    return true;
  }
  if (readMultiStockAdds(body)?.specs.length && readMultiStockAdds(body)!.specs.length >= 2) {
    await handleStockText(client, body);
    return true;
  }

  if (cancelConfirm && control === "yes") return false;

  if (intake && stock && stock.action.op === "add_item" && stock.action.spec && /^(skip|btn_skip)$/i.test(body.trim()) && stockDraftStep(stock.action.spec, Boolean(stock.rateSkipped)) === "rate") {
    await writeStockDraft(client, intake.id, stock.action.spec, body, "CONFIRM", true);
    await showStockDraft(client, stock.action.spec, "", true);
    return true;
  }
  if (intake && stock && stock.action.op === "add_item" && stock.action.spec && stockDraftStep(stock.action.spec, Boolean(stock.rateSkipped)) === "hsn") {
    const hsnTurn = applySpecHsnReply(stock.action.spec, body);
    if (hsnTurn) {
      const step = stockDraftStep(hsnTurn.spec, Boolean(stock.rateSkipped));
      await writeStockDraft(client, intake.id, hsnTurn.spec, body, step === "confirm" ? "CONFIRM" : "ASKING", Boolean(stock.rateSkipped));
      if (hsnTurn.buttons) await botReplyWithButtons(client, hsnTurn.reply, [...HSN_BUTTONS], { important: false, footer: "Button dabayein ya option likhein" });
      else await showStockDraft(client, hsnTurn.spec, hsnTurn.reply, Boolean(stock.rateSkipped), intake.id);
      return true;
    }
  }
  if (voucher && intake && (voucher.asking === "hsn" || voucher.asking === "hsnUnknown" || voucher.asking === "hsnCategory" || voucher.asking === "hsnConfirm")) {
    const hsnTurn = applyDraftHsnReply(voucher, body);
    if (hsnTurn) {
      await ask(client, intake.id, hsnTurn.draft, hsnTurn.reply);
      return true;
    }
  }
  if (voucher && intake && inPurchaseConfirmFlow(voucher)) {
    if (await handlePurchaseConfirmReply(client, intake.id, voucher, body, waMessageId, role)) return true;
  }
  if (control === "no" && intake) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, cancelConfirm ? "Theek hai, entry cancel nahi ki. Sab pehle jaisa safe hai." : "Theek hai, cancel kar diya. Kuch save nahi hua.", false);
    return true;
  }
  if (control === "yes" && intake) {
    if (stock) {
      if (stock.action.op === "add_item_multi") {
        await handleStockIntake(client, intake, body);
        return true;
      }
      if (stock.action.op === "add_item" && stock.action.spec && stockDraftStep(stock.action.spec, Boolean(stock.rateSkipped)) !== "confirm") {
        await showStockDraft(client, stock.action.spec, "Pehle ye details chahiye.", Boolean(stock.rateSkipped));
        return true;
      }
      await handleStockIntake(client, intake, "haan");
    }
    else if (money) await handleMoneyIntake(client, intake, "haan");
    else if (voucher) {
      if (voucher.kind === "purchase") {
        if (await handlePurchaseConfirmReply(client, intake.id, voucher, body, waMessageId, role)) return true;
        await ask(client, intake.id, voucher);
        return true;
      }
      if (intake.status === "CONFIRM" && !nextQuestion(voucher)) await saveEntry(client, intake.id, voucher, waMessageId, role);
      else await ask(client, intake.id, voucher);
    } else await botReply(client, "Save karne ke liye draft poora nahi hai.", false);
    return true;
  }
  if (control && !intake) {
    await botReply(client, control === "yes" ? "Abhi koi draft pending nahi hai. Naya message bhejiye, jaise: _Ramesh se 5000 cash mila_ ya _stock add karna hai_." : "Theek hai. 🙂", false);
    return true;
  }
  if (cancelConfirm) {
    await botReply(client, "Aakhri entry cancel karni hai? *haan* ya *nahi* likhiye.", false);
    return true;
  }

  if (voucher && intake && /^(kyun|kyu|why|kaise|explain|samjhao|btn_kyun|btn_why)\s*[?!.]*$/i.test(body.trim())) {
    await explainDraft(client, voucher);
    return true;
  }

  const draftKind: "stock" | "voucher" | "money" | "other" | null = stock ? "stock" : voucher ? "voucher" : money ? "money" : intake ? "other" : null;
  const draftJson: Record<string, unknown> | null = stock
    ? stock.action.op === "add_item" && stock.action.spec
      ? { type: "new_stock_item", name: stock.action.spec.name || null, unit: stock.action.spec.unit, rate: stockRateOf(stock.action.spec), opening_stock: stock.action.spec.opening, rate_skipped: Boolean(stock.rateSkipped), bot_is_asking: ({ name: "item_name", opening: "opening stock quantity + unit and rate", rate: "per unit rate", confirm: "save confirmation (haan/cancel)" } as Record<string, string>)[stockDraftStep(stock.action.spec, Boolean(stock.rateSkipped))] }
      : { type: "stock_" + stock.action.op, item: stock.action.name ?? null, bot_is_asking: "save confirmation (haan/cancel)" }
    : voucher
      ? {
          type: "voucher",
          kind: voucher.kind,
          party: voucher.party,
          amount: voucher.amount,
          mode: voucher.mode,
          date: voucher.date,
          gst_rate: voucher.gstRate,
          items: (voucher.items?.length ?? 0) > 0
            ? voucher.items!.map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, rate: l.rate, amount: l.amount }))
            : null,
          purchase_purpose: voucher.purchasePurpose || null,
          bot_is_asking: voucher.asking || "save confirmation (haan/cancel)",
        }
      : intake
        ? { type: draftKind }
        : null;

  const result = await understandLiveTurn({
    message: body,
    draft: draftJson,
    draftKind,
    history: await recentHistory(client),
    businessContext: await liveBusinessContext(client, role, body),
    isVoiceTranscript: isVoice,
  });
  if (!result.ok) {
    captureServerError(new Error("live-turn failed: " + result.error), { workspaceId: client.workspaceId, wamid: waMessageId, stage: "live_turn" });
    await botReply(client, LIVE_RETRY_TEXT, false);
    return true;
  }
  const turn = result.turn;
  const reply = turn.reply?.trim() || "";
  const noFields = !turn.itemName && turn.rate === null && turn.openingStock === null && !turn.party && turn.amount === null && !turn.voucherKind && turn.gstRate === null && !turn.mode;
  const multiParsed = readMultiStockAdds(body);
  if (multiParsed && multiParsed.specs.length >= 2) {
    await handleStockText(client, body);
    return true;
  }

  // Commands the rules carry out. Only when no draft is waiting on this
  // message, so "cancel" for an open draft is never mistaken for undo.
  if (!intake && turn.intent === "undo") return { reroute: "undo last entry" };
  if (!intake && turn.intent === "party_add" && turn.party) return { reroute: "party add " + turn.party };
  if (!intake && turn.intent === "reminder") return { reroute: "payment reminder " + (turn.party ?? "") };

  if (turn.action === "cancel") {
    if (intake) await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, reply || (intake ? "Theek hai, cancel kar diya. Kuch save nahi hua." : "Theek hai. 🙂"), false);
    return true;
  }

  if (turn.action === "confirm") {
    if (stock?.action.op === "add_item_multi" && intake) {
      await handleStockIntake(client, intake, body);
      return true;
    }
    if (intake && (stock || voucher || money)) await botReply(client, (reply ? reply + "\n\n" : "") + "Save karne ke liye *haan* likhiye, ya *cancel*.", false);
    else await botReply(client, reply || "Abhi koi draft pending nahi hai.", false);
    return true;
  }

  if (readMultiStockAdds(body)?.specs.length && readMultiStockAdds(body)!.specs.length >= 2) {
    await handleStockText(client, body);
    return true;
  }

  if (
    turn.intent === "stock_add" &&
    !turn.itemName &&
    turn.rate === null &&
    turn.openingStock === null &&
    !(stock && (stock.action.op === "add_item" || stock.action.op === "add_item_multi"))
  ) {
    if (stockMultiOpen || (readMultiStockAdds(body)?.specs.length ?? 0) >= 2) {
      if (stockMultiOpen && intake) await handleStockIntake(client, intake, body);
      else await handleStockText(client, body);
      return true;
    }
    await writeStockDraft(client, null, emptyStockSpec(), body, "ASKING");
    await botReply(client, reply || "📦 *Naya Item Add Karein*\n\nItem ka naam batao — saath mein rate aur stock bhi likh sakte ho.\n_Example: Cement 250 rs 100 bag_", false);
    return true;
  }

  if (turn.rateSkipped && stock && stock.action.op === "add_item" && stock.action.spec && stockDraftStep(stock.action.spec, false) === "rate") {
    await writeStockDraft(client, intake!.id, stock.action.spec, body, "CONFIRM", true);
    await showStockDraft(client, stock.action.spec, "", true);
    return true;
  }

  const startKinds = ["receipt", "payment", "sale", "purchase", "contra", "credit_note", "debit_note"];
  const startKind = turn.voucherKind ?? (startKinds.includes(turn.intent ?? "") ? turn.intent : turn.intent === "expense" ? "payment" : turn.intent === "income" ? "receipt" : "");
  if (turn.action === "clarify" && startKind && !voucher && !stock && !money) {
    const fresh = emptyEntryDraft(body.slice(0, 500));
    fresh.kind = startKind as EntryDraft["kind"];
    if (turn.party) fresh.party = turn.party;
    if (turn.amount !== null && turn.amount > 0) fresh.amount = turn.amount;
    if (turn.mode) fresh.mode = turn.mode === "cash" ? "Cash" : turn.mode === "bank" ? "Bank" : "Credit";
    if (turn.gstRate !== null) fresh.gstRate = turn.gstRate;
    if ((startKind === "purchase" || startKind === "sale") && turn.itemName) {
      fresh.items = [{ name: turn.itemName, qty: turn.qty, unit: turn.unit ?? "", rate: turn.unitRate, gstRate: null, amount: null }];
    }
    if (startKind === "purchase") {
      const rows = await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { name: true, aliases: true }, take: 200 });
      fresh.purchasePurpose = resolvePurchasePurpose({ kind: "purchase", itemName: turn.itemName, fromModel: turn.purchasePurpose, text: body, knownItems: rows.flatMap((i) => [i.name, ...i.aliases]) }) ?? "resale";
    }
    fresh.date = new Date().toISOString().slice(0, 10);
    await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: "ASKING" }, data: { status: "CANCELLED" } });
    const created = await prisma.intake.create({ data: { workspaceId: client.workspaceId, clientId: threadOf(client), raw: body.slice(0, 500), parsed: JSON.parse(JSON.stringify(fresh)), status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) } });
    await ask(client, created.id, fresh);
    return true;
  }

  if ((turn.action === "chat" || turn.action === "clarify") && noFields && !(stock && stock.action.op === "add_item" && turn.action === "clarify" && reply === "")) {
    await botReply(client, reply || "Samajh gaya. Thoda aur bataiye, aap kya karna chahte hain?", false);
    return true;
  }

  if (turn.action === "report" || turn.intent === "report" || turn.intent === "stock_query") {
    const kind = (turn.reportKind || (turn.intent === "stock_query" ? "stock" : "")).toLowerCase();
    if (kind === "party_items" || ((turn.intent === "stock_query" || kind === "stock") && turn.party)) {
      const partyQuery = (turn.party || "").trim();
      const voucherFilter = turn.voucherKind === "purchase" ? "PURCHASE" : turn.voucherKind === "sale" ? "SALES" : undefined;
      const vouchers = await prisma.voucherDraft.findMany({
        where: {
          clientId: client.id,
          status: { not: "CANCELLED" },
          partyLedger: { contains: partyQuery, mode: "insensitive" },
          kind: voucherFilter ? voucherFilter : { in: ["PURCHASE", "SALES"] },
        },
        include: { lines: true },
        orderBy: { voucherDate: "desc" },
        take: 200,
      });
      if (!vouchers.length) {
        await botReply(client, "📦 *" + partyQuery + "* ke saath abhi koi " + (voucherFilter === "PURCHASE" ? "purchase" : voucherFilter === "SALES" ? "sale" : "purchase/sale") + " item entry nahi mili.", false);
        return true;
      }
      const agg = new Map<string, { name: string; modelName: string; qty: number; value: number; bills: number }>();
      let grandTotal = 0;
      for (const v of vouchers) {
        grandTotal += Number(v.amount || 0);
        for (const l of v.lines) {
          const key = (l.description + "|" + (l.modelName || "")).toLowerCase();
          const cur = agg.get(key) ?? { name: l.description, modelName: l.modelName || "", qty: 0, value: 0, bills: 0 };
          cur.qty += Number(l.quantity || 0);
          cur.value += Number(l.amount || 0);
          cur.bills += 1;
          agg.set(key, cur);
        }
      }
      const partyLabel = vouchers[0]!.partyLedger;
      const dirLabel = voucherFilter === "PURCHASE" ? "se Purchase" : voucherFilter === "SALES" ? "ko Sale" : "Purchase/Sale";
      const itemLines = [...agg.values()].slice(0, 30).map((it) => {
        const mdl = it.modelName ? " (" + it.modelName + ")" : "";
        const qStr = it.qty > 0 ? it.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + " qty · " : "";
        return "• *" + it.name + "*" + mdl + " — " + qStr + rupees(it.value) + " (" + it.bills + (it.bills === 1 ? " bill)" : " bills)");
      });
      await botReply(
        client,
        "📦 *" + partyLabel + "* " + dirLabel + " Details\n" +
          "Total Bills: *" + vouchers.length + "* · Total Value: *" + rupees(grandTotal) + "*\n\n" +
          itemLines.join("\n"),
        false,
      );
      return true;
    }
    if (turn.intent === "stock_query" || kind === "stock") {
      const items = await prisma.stockItem.findMany({
        where: { clientId: client.id },
        select: { id: true, name: true, modelName: true, unit: true, hsn: true, gstRate: true, openingStock: true, salePrice: true, purchasePrice: true },
        orderBy: { name: "asc" },
        take: 500,
      });
      const moveSums = items.length
        ? await prisma.stockMovement.groupBy({ by: ["itemId"], where: { itemId: { in: items.map((i) => i.id) } }, _sum: { qty: true } })
        : [];
      const movedMap = new Map(moveSums.map((m) => [m.itemId, Number(m._sum.qty ?? 0)]));
      const enriched = items.map((i) => {
        const currentQty = Math.round((Number(i.openingStock ?? 0) + (movedMap.get(i.id) ?? 0)) * 1000) / 1000;
        const rate = Number(i.purchasePrice || i.salePrice || 0);
        return { ...i, currentQty, rate, value: Math.round(Math.max(currentQty, 0) * rate * 100) / 100 };
      });
      if (turn.itemName) {
        const q = turn.itemName.toLowerCase();
        const hit = enriched.find((r) => r.name.toLowerCase() === q) ?? enriched.find((r) => r.name.toLowerCase().includes(q) || (r.modelName && r.modelName.toLowerCase().includes(q)));
        if (hit) {
          const detail = [
            "📦 *" + hit.name + "*" + (hit.modelName ? " (Model: " + hit.modelName + ")" : ""),
            "Current Stock: *" + qtyText(hit.currentQty, hit.unit) + "*",
            hit.rate > 0 ? "Rate: " + rupees(hit.rate) + " / " + hit.unit + " · Value: *" + rupees(hit.value) + "*" : "",
            hit.hsn ? "HSN: " + hit.hsn + " · Fixed GST: " + Number(hit.gstRate) + "%" : (Number(hit.gstRate) > 0 ? "Fixed GST: " + Number(hit.gstRate) + "%" : ""),
          ].filter(Boolean).join("\n");
          await botReply(client, detail, false);
        } else {
          await botReply(client, reply || "📦 *" + turn.itemName + "* stock mein nahi mila.", false);
        }
        return true;
      }
      if (!enriched.length) {
        await botReply(client, "📦 Abhi koi stock item add nahi hai.", false);
        return true;
      }
      const totalQty = Math.round(enriched.reduce((acc, r) => acc + Math.max(r.currentQty, 0), 0) * 1000) / 1000;
      const totalVal = Math.round(enriched.reduce((acc, r) => acc + r.value, 0) * 100) / 100;
      const listLines = enriched.slice(0, 40).map((i) => {
        const mdl = i.modelName ? " (" + i.modelName + ")" : "";
        const ratePart = i.rate > 0 ? " · " + rupees(i.rate) : "";
        const hsnPart = i.hsn ? " · HSN " + i.hsn + " (" + Number(i.gstRate) + "%)" : "";
        return "• *" + i.name + "*" + mdl + " — *" + qtyText(i.currentQty, i.unit) + "*" + ratePart + hsnPart;
      });
      await botReply(
        client,
        "📦 *Stock Details*\n" +
          "Total Items: *" + enriched.length + "* · Total Qty: *" + totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + "*" +
          (totalVal > 0 ? " · Total Value: *" + rupees(totalVal) + "*" : "") +
          "\n\n" + listLines.join("\n"),
        false,
      );
      return true;
    }
    const allowed = new Set(["cash_balance", "bank_balance", "receivables", "payables", "outstanding", "daybook", "sales", "purchases", "daily_summary", "party_ledger", "profit_loss", "balance_sheet", "trial_balance", "gst_summary"]);
    const denied = reportDenied(role, kind);
    if (denied) {
      await botReply(client, denied, false);
      return true;
    }
    if (allowed.has(kind) && kind !== "party_ledger") {
      const summary = await generateAccountingReport({ clientId: client.id, kind: kind as AccountingReportKind, text: body, now: new Date() });
      await botReply(client, summary, false);
      return true;
    }
    if (kind === "party_ledger" && turn.party) {
      const summary = await generateAccountingReport({ clientId: client.id, kind: "party_ledger", text: turn.party, now: new Date(), party: turn.party });
      await botReply(client, summary, false);
      return true;
    }
    await botReply(client, reply || "Kaunsa report chahiye? Jaise: cash balance, receivables, daybook.", false);
    return true;
  }

  // If the user is correcting the voucher kind of an open draft (e.g. "Its sales" on a bill image), edit in place instead of wiping the draft!
  const isKindCorrection = Boolean(voucher && turn.voucherKind && turn.voucherKind !== voucher.kind && !turn.party && turn.amount === null && !turn.itemName);
  const switching = turn.action === "switch_intent" && !isKindCorrection;

  if (voucher && voucher.kind === "purchase" && voucher.asking === "purchasePurpose" && !switching) {
    const answered = readPurposeAnswer(body) ?? purposeFromWords(body, voucher.items?.[0]?.name) ?? turn.purchasePurpose;
    if (answered) {
      const updated: EntryDraft = { ...voucher, purchasePurpose: answered };
      if (!turn.mode && !updated.mode) {
        const said = readModeAnswer(body);
        if (said.mode) updated.mode = said.mode === "cash" ? "Cash" : said.mode === "bank" ? "Bank" : "Credit";
        if (said.gstRate !== null && updated.gstRate === null) updated.gstRate = said.gstRate;
      }
      if (turn.mode && !updated.mode) updated.mode = turn.mode === "cash" ? "Cash" : turn.mode === "bank" ? "Bank" : "Credit";
      if (turn.gstRate !== null && updated.gstRate === null) updated.gstRate = turn.gstRate;
      if (turn.amount !== null && turn.amount > 0 && !updated.amount) updated.amount = turn.amount;
      if (turn.party && !updated.party) updated.party = turn.party;
      await ask(client, intake!.id, updated);
      return true;
    }
  }

  const stockDraftOpen = Boolean(stock && stock.action.op === "add_item" && stock.action.spec);
  const wantsStock = !stockMultiOpen && (turn.intent === "stock_add" || (stockDraftOpen && !switching && !turn.voucherKind && !turn.party));
  if (wantsStock) {
    const editingExisting = stockDraftOpen && !switching;
    const base: ItemSpec = editingExisting ? { ...stock!.action.spec! } : emptyStockSpec();
    const next: ItemSpec = { ...base };
    if (turn.itemName) next.name = turn.itemName;
    if (turn.modelName) next.modelName = turn.modelName;
    if (turn.rate !== null && turn.rate > 0) {
      next.salePrice = turn.rate;
      next.purchasePrice = turn.rate;
    }
    // Guard against phantom auto-qty: only accept openingStock if user actually wrote a number or explicit zero word.
    const bodyHasQty = /\d/.test(body) || /\b(zero|nil|khali|nahi|shunya|ek|do|teen|char|paanch|das|bees|pachas|sau|hazaar|hazar)\b/i.test(body);
    if (turn.openingStock !== null && bodyHasQty) next.opening = turn.openingStock;
    const statedHsn = Boolean(turn.hsn && new RegExp("\\b" + String(turn.hsn).replace(/\D/g, "") + "\\b").test(body));
    if (next.name && statedHsn && turn.hsn) {
      const resolvedTax = resolveItemHsnAndGst({
        name: next.name,
        modelName: next.modelName,
        hsn: turn.hsn,
        gstRate: turn.gstRate,
        existingHsn: next.hsnConfirmed ? next.hsn : "",
        existingGstRate: next.gstRate,
      });
      if (resolvedTax.hsn) {
        next.hsn = resolvedTax.hsn;
        next.hsnConfirmed = true;
        next.hsnSkipped = false;
        next.hsnSuggested = "";
        next.hsnPhase = "";
      }
      if (resolvedTax.gstRate !== null) next.gstRate = resolvedTax.gstRate;
    }
    if (turn.unit) {
      const u = unitOf(turn.unit);
      const nameIsUnit = Boolean(u) && unitOf(next.name) === u && !next.name.includes(" ");
      if (u && !nameIsUnit) next.unit = u;
    }
    if (next.name && isFillerItemName(next.name)) next.name = "";
    if (next.name && !editingExisting) {
      const same = await prisma.stockItem.findFirst({ where: { clientId: client.id, name: { equals: next.name, mode: "insensitive" } } });
      if (same) {
        await botReply(client, same.name + " pehle se stock me hai.", false);
        return true;
      }
    }
    const rateSkipped = Boolean(editingExisting && stock?.rateSkipped) || turn.rateSkipped;
    const step = stockDraftStep(next, rateSkipped);
    const stockIntakeId = await writeStockDraft(client, editingExisting && intake ? intake.id : null, next, body, step === "confirm" ? "CONFIRM" : "ASKING", rateSkipped);
    if (!next.name && reply) await botReply(client, reply, false);
    else await showStockDraft(client, next, editingExisting && step === "confirm" && stockDraftStep(base, Boolean(stock?.rateSkipped)) === "confirm" ? "✏️ Badal diya." : "", rateSkipped, stockIntakeId);
    return true;
  }

  if (voucher && !switching && !turn.mode && (voucher.asking === "mode" || voucher.asking === "gstRate" || voucher.asking === "partyMode" || voucher.asking === "purchasePurpose")) {
    const said = readModeAnswer(body);
    if (said.mode) turn.mode = said.mode;
    if (said.gstRate !== null && turn.gstRate === null && voucher.gstRate === null && voucher.asking === "gstRate") turn.gstRate = said.gstRate;
  }
  const merged = mergeVoucherTurn(voucher && !switching ? voucher : null, turn, body);
  const voucherKind = merged.kind;
  if (voucherKind || (voucher && !switching)) {
    if (turn.qty !== null || turn.unitRate !== null || (turn.itemName && voucher)) merged.changed = true;
    if (turn.items && turn.items.length > 1) merged.changed = true;
    if (turn.purchasePurpose || (voucher && !switching && voucher.asking === "purchasePurpose" && (readPurposeAnswer(body) || purposeFromWords(body, voucher.items?.[0]?.name)))) merged.changed = true;
    if (voucher && !switching && intake && !merged.changed) {
      // Nothing new understood: keep the draft as it is and ask again for whatever is still
      // missing. This goes through ask() so the business records are consulted first and a
      // question the saved item can already answer is dropped rather than repeated.
      await ask(client, intake.id, voucher, reply || "");
      return true;
    }
    const base = voucher && !switching ? voucher : emptyEntryDraft(body.slice(0, 500));
    const extraction: Extraction = { intent: (voucherKind || base.kind || "clarify_reply") as Extraction["intent"] };
    if (merged.party) extraction.party = merged.party;
    if (merged.amount !== null) extraction.amount = merged.amount;
    if (merged.mode) extraction.payment_mode = merged.mode;
    if (merged.date) extraction.date = merged.date;
    if (merged.gstRate !== null) extraction.gst_rate = merged.gstRate;
    // Price/size guard: if text has an explicit rupee price like "3 pound cake ka price 1000rs." and model returned 3, fix amount.
    const explicitRupees = extractExplicitPrice(body);
    if (explicitRupees !== null && merged.amount !== null && merged.amount < explicitRupees && turn.unitRate === null) {
      const sizeLead = /^\s*(\d+(?:\.\d+)?)\s*(?:pound|lb|kg|g|gm|ml|ltr|ton|inch|ft)\b/i.exec(body);
      if (sizeLead && Number(sizeLead[1]) === merged.amount) {
        merged.amount = explicitRupees;
        extraction.amount = explicitRupees;
      }
    }
    const items = await prisma.stockItem.findMany({ where: { clientId: client.id }, select: { name: true, modelName: true, aliases: true, unit: true, hsn: true, gstRate: true, salePrice: true, purchasePrice: true }, take: 200 });
    const priceRows = items.map((i) => ({ name: i.name, modelName: i.modelName || undefined, aliases: i.aliases, unit: i.unit, hsn: i.hsn || undefined, gstRate: Number(i.gstRate), salePrice: Number(i.salePrice), purchasePrice: Number(i.purchasePrice) }));
    const existingLine = base.items?.length === 1 ? base.items[0]! : null;
    const bill = priceItemBill({
      kind: voucherKind || base.kind || "",
      itemName: turn.itemName,
      modelName: turn.modelName,
      qty: turn.qty,
      unit: turn.unit,
      unitRate: turn.unitRate,
      amount: merged.amount,
      amountIsRupees: hasMoneyWord(body),
      rawText: body,
      existingLine,
      rows: priceRows,
    });
    if (bill.kind !== "none") {
      delete extraction.amount;
      merged.amount = null;
    }
    const next = applyExtraction(base, extraction, new Date(), items.map((i) => i.name));
    if (!next.kind && base.kind) next.kind = base.kind;
    if (!next.party && base.party) next.party = base.party;
    const multiItem = turn.items && turn.items.length > 1 ? turn.items : null;
    if (multiItem) {
      // One message naming several products: keep every line. ask() prices whatever the
      // item master already knows, so only a genuinely new product triggers a question.
      let lines = multiItem.map((line) => ({
        name: line.name ?? "",
        modelName: line.modelName || undefined,
        qty: line.qty,
        unit: line.unit || "",
        rate: line.unitRate,
        gstRate: null as number | null,
        amount: line.qty && line.unitRate ? Math.round(line.qty * line.unitRate * 100) / 100 : null,
      }));
      const priced = priceLinesFromSavedRates(lines, priceRows, voucherKind || base.kind || "sale");
      if (priced) lines = priced.lines as typeof lines;
      next.items = lines;
      const stated = lines.every((l) => (l.amount ?? 0) > 0) ? lines.reduce((sum, l) => sum + (l.amount ?? 0), 0) : null;
      next.amount = merged.amount ?? (priced?.total ?? (stated !== null ? Math.round(stated * 100) / 100 : null));
    } else if (bill.kind === "priced") {
      next.items = [bill.line];
      next.amount = bill.amount;
    } else if (bill.kind === "need_rate") {
      next.items = [bill.line];
      next.amount = null;
    } else {
      if (existingLine && !next.items?.length) next.items = base.items;
      if (!next.amount && base.amount) next.amount = base.amount;
      // Keep named item (with modelName) on Sale, Purchase, Payment, AND Receipt!
      if ((next.kind === "purchase" || next.kind === "sale" || next.kind === "payment" || next.kind === "receipt") && turn.itemName && !next.items?.length) {
        const row = findStockRow(turn.itemName, priceRows);
        next.items = [{ name: row?.name ?? turn.itemName, modelName: turn.modelName || row?.modelName || undefined, hsn: row?.hsn || undefined, qty: turn.qty, unit: turn.unit || row?.unit || "", rate: turn.unitRate, gstRate: row?.gstRate ?? null, amount: next.amount }];
      }
    }
    if (next.kind === "purchase") {
      const purpose = resolvePurchasePurpose({
        kind: "purchase",
        itemName: next.items?.[0]?.name ?? turn.itemName ?? null,
        current: voucher && !switching ? base.purchasePurpose ?? null : null,
        fromModel: turn.purchasePurpose,
        text: body,
        knownItems: items.flatMap((i) => [i.name, ...i.aliases]),
        answering: Boolean(voucher && !switching && voucher.asking === "purchasePurpose"),
      });
      next.purchasePurpose = purpose ?? "resale";
      if (voucher && !switching && base.purchasePurpose === "" && next.purchasePurpose) merged.changed = true;
    } else {
      delete next.purchasePurpose;
    }
    if (isKindCorrection && base.soldBy && base.billTo) {
      if (next.kind === "sale" && base.billTo.name) { next.party = base.billTo.name; next.gstin = base.billTo.gstin || next.gstin; }
      else if (next.kind === "purchase" && base.soldBy.name) { next.party = base.soldBy.name; next.gstin = base.soldBy.gstin || next.gstin; }
    }
    if (next.gstRate === null && base.gstRate !== null) next.gstRate = base.gstRate;
    // Reuse a saved, previously confirmed item HSN. Never invent one from the product name.
    if ((next.kind === "sale" || next.kind === "purchase") && next.items?.length) {
      next.items = next.items.map((line) => {
        const matched = line.name ? findStockRow(line.name, priceRows) : null;
        if (!matched?.hsn) return line;
        return {
          ...line,
          hsn: line.hsn || matched.hsn,
          gstRate: line.gstRate ?? (matched.gstRate && matched.gstRate > 0 ? matched.gstRate : null),
          unit: line.unit || matched.unit,
        };
      });
      const head = next.items?.[0];
      const matched = head?.name ? findStockRow(head.name, priceRows) : null;
      if (matched?.hsn) {
        next.hsn = matched.hsn;
        next.hsnConfirmed = true;
        next.hsnSkipped = false;
        if (next.gstRate === null && merged.gstRate === null && matched.gstRate) next.gstRate = matched.gstRate;
      }
    }
    if (!next.date) next.date = base.date || new Date().toISOString().slice(0, 10);
    const toAsk = next.kind === "purchase" ? resetPurchaseConfirm(next) : next;
    let id: string;
    if (voucher && !switching && intake) id = intake.id;
    else {
      await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: "ASKING" }, data: { status: "CANCELLED" } });
      const created = await prisma.intake.create({ data: { workspaceId: client.workspaceId, clientId: threadOf(client), raw: body.slice(0, 500), parsed: JSON.parse(JSON.stringify(toAsk)), status: "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) } });
      id = created.id;
    }
    await ask(client, id, toAsk, reply && turn.action === "clarify" ? reply : "");
    return true;
  }

  await botReply(client, reply || "Samajh gaya. Aap entry karna chahte hain, stock add karna hai, ya koi report dekhna hai?", false);
  return true;
}


