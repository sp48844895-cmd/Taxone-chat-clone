import { ACCOUNTING_ASSISTANT_RULES } from "@/lib/ai/accounting-assistant";
import { formatFewShotBlock, formatWorkspaceContext } from "@/lib/ai/few-shot";
import { aiFetch } from "@/lib/ai-usage/record";
import { extractionSchema, indiaDate, ruleExtract, type EntryDraft, type Extraction, type NluContext } from "./nlu";
import { partyIsItem } from "./items";

/** The model call is plain fetch so tests can hand in a fake. */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export type AiSettings = {
  apiKey: string;
  mode: string;
  model: string;
  timeoutMs: number;
};

export type Understanding = { extraction: Extraction; source: "ai" | "rules"; model?: string; error?: string };

const DEFAULT_MODELS = ["claude-sonnet-4-6", "claude-haiku-4-5"];

export function aiSettingsFromEnv(env: Record<string, string | undefined> = process.env): AiSettings {
  return {
    apiKey: (env.ANTHROPIC_API_KEY ?? "").trim(),
    mode: (env.AI_MODE ?? "mock").trim().toLowerCase(),
    model: (env.ANTHROPIC_MODEL ?? "").trim(),
    timeoutMs: Number(env.ANTHROPIC_TIMEOUT_MS ?? "") || 15000,
  };
}

export function aiEnabled(settings: AiSettings): boolean {
  return settings.mode === "live" && settings.apiKey.length > 0;
}

const TOOL = {
  name: "record_message",
  description: "Record what the customer's WhatsApp message means for their accounts books.",
  input_schema: {
    type: "object",
    properties: {
      intent: {
        type: "string",
        enum: ["sale", "purchase", "payment", "receipt", "contra", "credit_note", "debit_note", "journal", "add_client", "report", "cancel_last_entry", "send_reminder", "daily_summary", "advice", "help", "greeting", "cancel", "confirm", "deny", "clarify_reply", "income", "expense", "unknown"],
      },
      kind_certain: { type: "boolean", description: "False when the entry type is a guess (money came in or went out, but sale vs payment is not said)." },
      party: { type: ["string", "null"], description: "Party / firm / person (customer or supplier) name, copied exactly as the customer wrote it (same spelling and capital letters), e.g. Ayush Enterprises. NEVER a product / stock item such as cement, chawal, mobile cover. Null when no party is named." },
      items: {
        type: ["array", "null"],
        description: "Stock items bought or sold, e.g. '5000kg cement' -> [{name: cement, qty: 5000, unit: kg}]. A per-unit rate (per kg 50, 50 rs per kg, @50/kg) goes in rate, and amount = qty x rate.",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            qty: { type: ["number", "null"] },
            unit: { type: ["string", "null"] },
            rate: { type: ["number", "null"] },
            amount: { type: ["number", "null"] },
          },
          required: ["name"],
        },
      },
      amount: { type: ["number", "null"], description: "Rupees as a number. 1 lac = 100000, 50k = 50000, dedh lakh = 150000." },
      gst_rate: { type: ["number", "null"], description: "GST percent, e.g. 18. 0 when they say no GST." },
      amount_includes_gst: { type: ["boolean", "null"], description: "true if the amount already includes GST (milake, inclusive, total), false if GST is on top (plus, extra, +18%), null if not said." },
      invoice_no: { type: ["string", "null"] },
      date: { type: ["string", "null"], description: "YYYY-MM-DD. Resolve aaj/kal/parso against today; kal in past tense (aaya tha, diya) is yesterday." },
      payment_mode: { type: ["string", "null"], enum: ["cash", "bank", "credit", null] },
      gstin: { type: ["string", "null"] },
      phone: { type: ["string", "null"] },
      email: { type: ["string", "null"] },
      report_kind: { type: ["string", "null"], enum: ["sales", "purchases", "outstanding", "bank", "gst", "daybook", "cash_balance", "bank_balance", "party_ledger", "receivables", "payables", "stock", "profit_loss", "balance_sheet", "trial_balance", "gst_summary", null] },
      category: { type: ["string", "null"], description: "For income / expense only: a short category such as Fuel, Rent, Salary, Food & Tea, Travel, Interest." },
      received_amount: {
        type: ["number", "null"],
        description: "Sale or purchase bill only: rupees already received from the party (sale) or paid to the party (purchase) at bill time, i.e. advance or part payment. '2 lakh ka bill bana, party ne 1 lakh de diya' -> amount 200000, received_amount 100000. Null when not said.",
      },
      received_full: { type: ["boolean", "null"], description: "Sale or purchase bill only: true when they say the whole bill was paid at bill time (poora payment mil gaya, full paid)." },
      from_account: { type: ["string", "null"], description: "Contra only: source Cash or Bank ledger (e.g. Cash, HDFC Bank, SBI Bank)." },
      to_account: { type: ["string", "null"], description: "Contra only: destination Cash or Bank ledger (e.g. HDFC Bank, Cash, SBI Bank)." },
      bank_name: { type: ["string", "null"], description: "Specific bank name if mentioned (e.g. HDFC Bank, SBI Bank)." },
      expense_head: { type: ["string", "null"], description: "Expense head for business payment/expense (e.g. Electricity Expense, Rent Expense)." },
      reference: { type: ["string", "null"], description: "Original invoice or bill reference for Credit Note, Debit Note, or bill-wise Receipt/Payment." },
      narration: { type: ["string", "null"], description: "Short narration or reason for the entry." },
      state: { type: ["string", "null"], description: "Indian state name or 2-digit GST state code if mentioned for party." },
      advice_reply: { type: ["string", "null"], description: "For intent advice only: short general accounting/GST answer in user language, ending with a note to confirm final compliance with a CA." },
      journal_lines: {
        type: ["array", "null"],
        description: "For intent journal (accountant/owner only): balanced DR and CR ledger lines.",
        items: {
          type: "object",
          properties: {
            ledger: { type: "string" },
            side: { type: "string", enum: ["DR", "CR"] },
            amount: { type: "number" },
          },
          required: ["ledger", "side", "amount"],
        },
      },
    },
    required: ["intent"],
  },
} as const;

function describeDraft(draft: EntryDraft | null): string {
  if (!draft) {
    return "none";
  }
  const parts = [
    "type=" + (draft.kind || "?"),
    "party=" + (draft.party || "?"),
    "amount=" + (draft.amount ?? "?"),
    "items=" + (draft.items?.length ? draft.items.map((item) => [item.name, item.qty ?? "?", item.unit, item.rate ? "@" + item.rate : ""].join(" ")).join("; ") : "?"),
    "mode=" + (draft.mode || "?"),
    "gst_rate=" + (draft.gstRate ?? "?"),
    "amount_includes_gst=" + (draft.gstIncluded ?? "?"),
    "date=" + (draft.date || "?"),
    "received_amount=" + (draft.receivedFull ? "full" : draft.received ?? "?"),
  ];
  const asking = draft.asking ? " The bot just asked about: " + draft.asking + "." : " The bot showed the summary and asked for haan to save.";
  return parts.join(", ") + "." + asking + " (type in = money came from the party, out = money went to the party)";
}

export function systemPrompt(context: NluContext): string {
  const today = indiaDate(context.now);
  const role = context.userRole ?? "owner";
  const state = context.businessState || "unknown";
  const parties = context.knownParties?.length ? context.knownParties.slice(0, 40).join(", ") : "none";
  const items = context.knownItems?.length ? context.knownItems.slice(0, 40).join(", ") : "none";
  return [
    ACCOUNTING_ASSISTANT_RULES,
    "You are Taxone, a WhatsApp accounting assistant for Indian business owners, retailers, and accountants using Taxone Books.",
    "Messages arrive in Hindi, Hinglish, or English (often casual or with typos). Call record_message exactly once with structured JSON.",
    "You never write to books yourself: the backend validates, computes GST and double-entry Dr/Cr in code, and saves only after explicit user confirmation.",
    "",
    "CONTEXT:",
    "today: " + today + " (India) | user_role: " + role + " | business_state: " + state,
    "known_parties: " + parties,
    "known_items: " + items,
    "",
    formatFewShotBlock(["voucher", "report", "confirm"], 14),
    (() => {
      const ws = formatWorkspaceContext({
        parties: context.knownParties,
        stockItems: context.knownItemDetails ?? context.knownItems?.map((name) => ({ name })),
        units: context.knownUnits,
        ragSnippets: context.ragSnippets,
      });
      return ws ? "WORKSPACE CONTEXT:\n" + ws : "";
    })(),
    "Pending entry: " + describeDraft(context.draft),
    "",
    "SUPPORTED INTENTS:",
    "- Vouchers: sale, purchase, receipt, payment, contra (cash<->bank or bank<->bank), credit_note (sales return/discount), debit_note (purchase return), journal (accountant/owner adjustments only).",
    "- Masters: add_client (create/update party with GSTIN/state/phone/email).",
    "- Reports (intent=report + report_kind): daybook, cash_balance, bank_balance, party_ledger, receivables, payables, stock, profit_loss, balance_sheet, gst_summary, sales, purchases, outstanding, bank, gst.",
    "- Actions: cancel_last_entry (undo/cancel last saved voucher), send_reminder (payment reminder), daily_summary (today summary), advice (general accounting/GST question), income, expense, help, greeting, cancel, confirm, deny, clarify_reply, unknown.",
    "",
    "STRICT RULES:",
    "1. Never guess missing amount, party, quantity, rate, or date. Leave missing fields null so the backend asks ONE clear question at a time.",
    "2. If date is not stated, leave null (backend defaults to today). Resolve relative dates like aaj, kal, parso, pichle somvar into YYYY-MM-DD against today.",
    "3. Normalize Hinglish amounts: 5k=5000, 5 hazar=5000, 1.5 lakh=150000, dedh lakh=150000, paanch sau=500.",
    "4. Copy party and item names EXACTLY as typed by the user (same spelling/capitalization, including words like Party, Customer, Supplier, Traders). Backend handles fuzzy matching and disambiguation.",
    "5. Payment mode normalization: cash/nagad => cash; UPI/GPay/PhonePe/Paytm/NEFT/RTGS/IMPS/cheque/bank => bank; udhaar/baki/credit => credit.",
    "6. Never calculate GST/tax yourself. Only extract gst_rate and amount_includes_gst (true if milake/inclusive/total, false if plus/extra/+18%, null if unstated). Backend computes CGST+SGST vs IGST from business_state and party state.",
    "7. Entry disambiguation: X se 1 lac aaya + 18% gst => sale (kind_certain=true); without GST, X se 1 lac aaya => receipt (kind_certain=false); X ko 50k diya => payment (kind_certain=false).",
    "8. Bill with advance/part payment (2 lakh ka bill, 1 lakh mila) => sale/purchase with amount=200000, received_amount=100000.",
    "9. Statements carrying an amount (Ramesh ka 5000 baki hai) are NOT reports. Use report only when asking for a summary, balance, list, ledger, or statement.",
    "10. For general accounting/GST advice questions, use intent=advice and put a short, simple answer in advice_reply in the user language, ending with a note to confirm final compliance with a CA.",
    "11. Never invent discounts, items, parties, or values the user did not mention.",
    "12. If the message is unrelated to accounting/books, use intent=unknown.",
    "13. Stock items vs party: in 'mai 5000kg cement kharida hu', '10 bag chawal becha', '500 pcs mobile cover kharida' the noun next to a quantity + unit is the STOCK ITEM (items), never the party. Only a customer/supplier/person/firm is the party. If no party is named, party is null.",
    "14. When the pending entry has an item with a quantity and the customer answers with a per-unit rate ('per kg 50 rupees', '50 rs per kg', '@ 50/kg'), put that rate on the item and set amount = qty x rate (5000 kg x 50 = 250000). Never set the item name as the party.",
    "15. Never assume a payment mode. Set payment_mode only when the customer says cash/upi/bank/credit etc.",
    "16. A pending entry is not a trap: if the customer clearly starts a new topic (add stock, a report, a new transaction), extract that new intent normally.",
  ].join("\n");
}

function userContent(text: string, context: NluContext): string {
  const history = context.history
    .slice(-6)
    .map((line) => (line.from === "customer" ? "Customer: " : "Bot: ") + line.text.slice(0, 400))
    .join("\n");
  return (history ? "Recent chat:\n" + history + "\n\n" : "") + "Latest customer message:\n" + text.slice(0, 1000);
}

/** Reads the tool call out of an Anthropic Messages API response. */
export function readToolInput(payload: unknown): Extraction | null {
  const content = (payload as { content?: unknown })?.content;
  if (!Array.isArray(content)) {
    return null;
  }
  const block = content.find((item) => item && typeof item === "object" && (item as { type?: string }).type === "tool_use");
  if (!block) {
    return null;
  }
  const input = { ...((block as { input?: Record<string, unknown> }).input ?? {}) };
  for (const key of Object.keys(input)) {
    if (input[key] === "" || input[key] === "null") input[key] = null;
  }
  if (typeof input.amount === "string") {
    const amount = Number(String(input.amount).replace(/[,₹\s]/g, ""));
    input.amount = Number.isFinite(amount) && amount > 0 ? amount : null;
  }
  if (typeof input.gst_rate === "string") {
    const rate = Number(String(input.gst_rate).replace(/%/g, ""));
    input.gst_rate = Number.isFinite(rate) ? rate : null;
  }
  const parsed = extractionSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** Keeps the model honest on the cases the rules know for sure. */
function reconcile(ai: Extraction, rules: Extraction, draftHasItemQty = false): Extraction {
  const result = { ...ai };
  const entry = ["sale", "purchase", "payment", "receipt"];
  // "X se 1 lac aaya": the rules know no type word was used, so the type must be asked.
  if (entry.includes(result.intent) && entry.includes(rules.intent) && rules.kind_certain === false && result.kind_certain !== false) {
    const inbound = rules.intent === "receipt";
    if ((inbound && (result.intent === "sale" || result.intent === "receipt")) || (!inbound && (result.intent === "purchase" || result.intent === "payment"))) {
      result.kind_certain = false;
    }
  }
  // "sale hai" in answer to the type question: the model may call it clarify_reply.
  if (result.intent === "clarify_reply" && entry.includes(rules.intent) && rules.kind_certain === true) {
    result.intent = rules.intent;
    result.kind_certain = true;
  }
  // "sale to Test Party": keep the full name when the model drops a trailing Party/Customer/Supplier word.
  if (result.party && rules.party && rules.party.toLowerCase().startsWith(result.party.trim().toLowerCase() + " ")) {
    const rest = rules.party.slice(result.party.trim().length).trim().toLowerCase();
    if (/^(party|customer|supplier)$/.test(rest)) {
      result.party = rules.party;
    }
  }
  // A clear sale / purchase / receipt / payment stays in the books even if the model calls it income or expense.
  if ((result.intent === "income" || result.intent === "expense") && entry.includes(rules.intent) && rules.kind_certain === true) {
    result.intent = rules.intent;
    result.kind_certain = true;
  }
  if (entry.includes(result.intent) && result.kind_certain == null) {
    result.kind_certain = true;
  }
  // Party names stay as the customer typed them: when the rules read a name from the message, its spelling and capitals win.
  if (rules.party && result.party && rules.party.trim().toLowerCase() !== result.party.trim().toLowerCase()) {
    result.party = rules.party;
  } else if (rules.party && result.party) {
    result.party = rules.party;
  }
  // "2 lakh ka bill, 1 lakh mila": the rules split the bill amount from the part payment, so they win on both.
  if (rules.received_amount != null || rules.received_full) {
    result.received_amount = rules.received_amount ?? null;
    result.received_full = rules.received_full ?? null;
    if (entry.includes(rules.intent) && (rules.intent === "sale" || rules.intent === "purchase") && rules.kind_certain === true) {
      result.intent = rules.intent;
      result.kind_certain = true;
    }
  } else if (result.received_amount != null && result.amount != null && result.received_amount === result.amount && !rules.received_full) {
    // The model read the bill amount twice; nothing was said about a part payment.
    result.received_amount = null;
  }
  // The amount written in the message wins over the model's reading.
  if (rules.amount && result.amount && rules.amount !== result.amount) {
    result.amount = rules.amount;
  }
  // Stock items: the rules read "5000kg cement" reliably; keep them, and never let an item become the party.
  const ruleItems = rules.items?.length ? rules.items : null;
  if (ruleItems) {
    const aiItems = result.items ?? [];
    result.items = ruleItems.map((item, index) => {
      const ai = aiItems[index];
      const rate = item.rate ?? ai?.rate ?? null;
      return { ...item, rate, amount: item.amount ?? (item.qty && rate ? Math.round(item.qty * rate * 100) / 100 : ai?.amount ?? null) };
    });
  }
  const items = result.items ?? [];
  if (result.party && items.length && partyIsItem(result.party, items.map((item) => ({ name: item.name, qty: item.qty ?? null, unit: item.unit ?? "", rate: item.rate ?? null, gstRate: null, amount: item.amount ?? null })))) {
    result.party = null;
  }
  if (items.length === 1 && items[0]!.amount && (!result.amount || result.amount === items[0]!.qty || result.amount === items[0]!.rate)) {
    result.amount = items[0]!.amount;
  }
  if (items.length > 1) {
    let total = 0;
    let complete = true;
    for (const item of items) {
      const amt = item.amount ?? (item.qty && item.rate ? Math.round(item.qty * item.rate * 100) / 100 : null);
      if (amt === null || amt <= 0) { complete = false; break; }
      total += amt;
    }
    if (complete) result.amount = Math.round(total * 100) / 100;
  }
  // The rules computed qty x rate for a per-unit rate answer.
  if (rules.amount && draftHasItemQty && result.amount !== rules.amount && ruleItems) {
    result.amount = rules.amount;
  }
  return result;
}

export async function understandMessage(
  text: string,
  context: NluContext,
  options: { settings?: AiSettings; fetchImpl?: FetchLike } = {},
): Promise<Understanding> {
  const rules = ruleExtract(text, context);
  const settings = options.settings ?? aiSettingsFromEnv();
  if (!aiEnabled(settings)) {
    return { extraction: rules, source: "rules" };
  }
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const models = [settings.model, ...DEFAULT_MODELS].filter((item, index, all) => item && all.indexOf(item) === index);
  let lastError = "";
  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "understand-message", fetchImpl, "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": settings.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 600,
          temperature: 0,
          system: systemPrompt(context),
          tools: [TOOL],
          tool_choice: { type: "tool", name: TOOL.name },
          messages: [{ role: "user", content: userContent(text, context) }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = model + ": HTTP " + response.status + " " + (await response.text()).slice(0, 200);
        if (response.status === 401 || response.status === 403) {
          break;
        }
        continue;
      }
      const extraction = readToolInput(await response.json());
      if (!extraction) {
        lastError = model + ": no usable tool output";
        continue;
      }
      return { extraction: reconcile(extraction, rules, Boolean(context.draft?.items?.length === 1 && context.draft.items[0]!.qty)), source: "ai", model };
    } catch (error) {
      lastError = model + ": " + (error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return { extraction: rules, source: "rules", error: lastError };
}
