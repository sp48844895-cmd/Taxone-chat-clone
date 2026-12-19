import { formatFewShotBlock, formatWorkspaceContext, type WorkspaceAiContext } from "@/lib/ai/few-shot";
import { aiFetch } from "@/lib/ai-usage/record";
import { aiEnabled, type AiSettings, type FetchLike } from "@/lib/desk/nlu-ai";
import { indiaDate } from "@/lib/desk/nlu";


import { cleanCategoryName, matchCategory, MONEY_MODES, type MoneyMode, type MoneyType } from "./categories";
import { isCasualIncome, type MoneyDraft } from "./parse";

const MODELS = ["claude-haiku-4-5", "claude-sonnet-4-6"];

const TOOL = {
  name: "record_money",
  description: "Record an income or expense entry from a small business owner's WhatsApp message.",
  input_schema: {
    type: "object",
    properties: {
      type: { type: "string", enum: ["INCOME", "EXPENSE"], description: "INCOME = money came in (salary received, interest, rent received, fees, refund). EXPENSE = money spent." },
      amount: { type: ["number", "null"], description: "Rupees. 1 lac = 100000, 5k = 5000." },
      category: { type: "string", description: "Best category. Prefer one from the list given; a short new name only when none fits." },
      party: { type: ["string", "null"], description: "Person, shop or firm the money went to or came from, if named." },
      date: { type: ["string", "null"], description: "YYYY-MM-DD. aaj = today, kal (past tense) = yesterday." },
      mode: { type: ["string", "null"], enum: ["Cash", "UPI", "Bank", null] },
      reference: { type: ["string", "null"], description: "UPI transaction / UTR number, or cheque number / NEFT / RTGS / IMPS reference, exactly as written. Null if not given." },
      bank_name: { type: ["string", "null"], description: "Bank name if written, e.g. SBI, HDFC. Null if not given." },
      bank_type: { type: ["string", "null"], enum: ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card", null], description: "For Bank: how it was paid, if said." },
    },
    required: ["type", "category"],
  },
} as const;

export type MoneyAiResult = { draft: MoneyDraft; model: string } | { error: string };

/**
 * Asks the model to fix the type, category and party of an entry the rules were unsure about.
 * Returns the rule draft unchanged when AI is off or fails.
 */
export async function refineMoneyDraft(
  text: string,
  draft: MoneyDraft,
  categories: Record<MoneyType, string[]>,
  settings: AiSettings,
  fetchImpl: FetchLike,
  now: Date,
  workspaceCtx?: WorkspaceAiContext,
): Promise<MoneyAiResult> {
  if (!aiEnabled(settings)) return { error: "ai off" };
  const system = [
    "You turn a WhatsApp message from an Indian small business owner into one income or expense entry. Messages are Hinglish, Hindi or English.",
    "Today is " + indiaDate(now) + " (India).",
    "Expense categories: " + categories.EXPENSE.join(", ") + ".",
    "Income categories: " + categories.INCOME.join(", ") + ".",
    "Never invent an amount or party. Call record_money once.",
    "Do not correct, translate or respell anything. Copy party names exactly as written, even if they look misspelled.",
    "",
    formatFewShotBlock(["money", "confirm"], 10),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
  ].filter(Boolean).join("\n");
  let lastError = "";
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "money-refine", fetchImpl, "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          max_tokens: 300,
          temperature: 0,
          system,
          tools: [TOOL],
          tool_choice: { type: "tool", name: TOOL.name },
          messages: [{ role: "user", content: text.slice(0, 600) }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = model + ": HTTP " + response.status;
        if (response.status === 401 || response.status === 403) break;
        continue;
      }
      const payload = (await response.json()) as { content?: { type?: string; input?: Record<string, unknown> }[] };
      const input = payload.content?.find((block) => block?.type === "tool_use")?.input;
      if (!input) {
        lastError = model + ": no tool output";
        continue;
      }
      return { draft: mergeAi(draft, input, categories), model };
    } catch (error) {
      lastError = model + ": " + (error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: lastError || "no model" };
}

/** Keeps the rule values the model has no reason to change (the amount the customer typed wins). */
export function mergeAi(draft: MoneyDraft, input: Record<string, unknown>, categories: Record<MoneyType, string[]>): MoneyDraft {
  const type: MoneyType = input.type === "INCOME" || input.type === "EXPENSE" ? input.type : draft.type;
  const rawCategory = typeof input.category === "string" ? input.category : "";
  const category = rawCategory ? matchCategory(rawCategory, categories[type]) || cleanCategoryName(rawCategory) : draft.category;
  const party = typeof input.party === "string" && input.party.trim() && input.party !== "null" ? input.party.trim().slice(0, 80) : draft.party;
  const date = typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : draft.date;
  const mode = MONEY_MODES.includes(input.mode as MoneyMode) ? (input.mode as MoneyMode) : draft.mode;
  const amount = draft.amount || (typeof input.amount === "number" && input.amount > 0 ? input.amount : 0);
  const fromAi = aiDetails(input);
  return {
    ...draft,
    type,
    category: category || draft.category,
    party,
    date,
    mode,
    amount,
    reference: draft.reference || fromAi.reference || "",
    bankName: draft.bankName || fromAi.bankName || "",
    bankType: draft.bankType || fromAi.bankType || "",
  };
}

const CASUAL_TOOL = {
  name: "read_shop_message",
  description: "Decide what a small shop owner's casual WhatsApp message is about.",
  input_schema: {
    type: "object",
    properties: {
      intent: { type: "string", enum: ["income", "expense", "add_item", "other"] },
      amount: { type: ["number", "null"] },
      category: { type: ["string", "null"] },
      party: { type: ["string", "null"] },
      date: { type: ["string", "null"], description: "YYYY-MM-DD" },
      mode: { type: ["string", "null"], enum: ["Cash", "UPI", "Bank", null] },
      reference: { type: ["string", "null"], description: "UPI transaction / UTR number, or cheque number / NEFT / RTGS / IMPS reference, exactly as written. Null if not given." },
      bank_name: { type: ["string", "null"], description: "Bank name if written, e.g. SBI, HDFC. Null if not given." },
      bank_type: { type: ["string", "null"], enum: ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card", null], description: "For Bank: how it was paid, if said." },
      item_name: { type: ["string", "null"], description: "For add_item: only the product name." },
      unit: { type: ["string", "null"], description: "For add_item: the unit stock is kept in (kg for '1200kg, 30kg per bag'), never the pack." },
      sale_price: { type: ["number", "null"] },
      opening_stock: { type: ["number", "null"] },
      pack_unit: { type: ["string", "null"], description: "The bag / box / carton / packet the item is sold in, when the message gives its size ('30 kg per bag' -> bag)." },
      pack_size: { type: ["number", "null"], description: "How much unit one pack holds ('30 kg per bag' -> 30)." },
      rate_per: { type: ["string", "null"], enum: ["pack", "unit", null], description: "Whether the rate is per pack (per bag 250) or per unit (per kg 8)." },
      opening_unit: { type: ["string", "null"], description: "The unit the stock number was written in (1200kg -> kg, 40 bag -> bag)." },
    },
    required: ["intent"],
  },
} as const;

const EDIT_TOOL = {
  name: "edit_money_draft",
  description: "Read a correction to an income or expense entry waiting for confirmation.",
  input_schema: {
    type: "object",
    properties: {
      correction: { type: "boolean" },
      type: { type: ["string", "null"], enum: ["INCOME", "EXPENSE", null] },
      amount: { type: ["number", "null"] },
      category: { type: ["string", "null"] },
      party: { type: ["string", "null"] },
      date: { type: ["string", "null"] },
      mode: { type: ["string", "null"], enum: ["Cash", "UPI", "Bank", null] },
      reference: { type: ["string", "null"], description: "UPI transaction / UTR number, or cheque number / NEFT / RTGS / IMPS reference, exactly as written. Null if not given." },
      bank_name: { type: ["string", "null"], description: "Bank name if written, e.g. SBI, HDFC. Null if not given." },
      bank_type: { type: ["string", "null"], enum: ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card", null], description: "For Bank: how it was paid, if said." },
    },
    required: ["correction"],
  },
} as const;

async function callTool(tool: { name: string }, system: string, content: string, settings: AiSettings, fetchImpl: FetchLike): Promise<Record<string, unknown> | null> {
  if (!aiEnabled(settings)) return null;
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "money-read", fetchImpl, "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 400, temperature: 0, system, tools: [tool], tool_choice: { type: "tool", name: tool.name }, messages: [{ role: "user", content: content.slice(0, 600) }] }),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) break;
        continue;
      }
      const payload = (await response.json()) as { content?: { type?: string; input?: Record<string, unknown> }[] };
      const input = payload.content?.find((block) => block?.type === "tool_use")?.input;
      if (input) return input;
    } catch (error) {
      console.warn("[money] AI read failed:", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

const numOrNull = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
const strOrNull = (value: unknown) => (typeof value === "string" && value.trim() && value !== "null" ? value.trim().slice(0, 80) : null);

export type CasualRead = {
  intent: "income" | "expense" | "add_item" | "other";
  amount: number | null;
  category: string | null;
  party: string | null;
  date: string | null;
  mode: string | null;
  itemName: string | null;
  unit: string | null;
  salePrice: number | null;
  opening: number | null;
  packUnit: string | null;
  packSize: number | null;
  ratePer: string | null;
  openUnit: string | null;
  reference?: string | null;
  bankName?: string | null;
  bankType?: string | null;
};

/** Asks the model about a message the rules did not understand: income, expense, a new stock item, or something else. */
export async function readCasualMessage(text: string, categories: Record<MoneyType, string[]>, settings: AiSettings, fetchImpl: FetchLike, now: Date): Promise<CasualRead | null> {
  const system = [
    "A small Indian shop owner writes casual Hinglish / Hindi / English to a WhatsApp bookkeeping bot. Word order varies.",
    "Today is " + indiaDate(now) + " (India).",
    "income = money the shop got (sales over the counter, 'maal becha', 'galle me aaye', 'Ramesh ne 500 diye', 'mile'). expense = money spent ('chai pe 50 gaye', bills, rent, auto).",
    "add_item = the owner wants to add / create a stock item, or just writes an item with its stock, size and rate: 'Cement 1200kg,  30kg per bag  per bag 250 rupaye' (unit kg, pack_unit bag, pack_size 30, rate_per pack, sale_price 250, opening_stock 1200, opening_unit kg). Formal sale / purchase invoices with a party ('sale to Ramesh', 'purchase from Sharma'), payments and receipts are other.",
    "Expense categories: " + categories.EXPENSE.join(", ") + ".",
    "Income categories: " + categories.INCOME.join(", ") + ".",
    "Never invent an amount. Call read_shop_message once.",
    "Do not correct, translate or respell anything. Copy party and item names exactly as written, even if they look misspelled.",
  ].join("\n");
  const input = await callTool(CASUAL_TOOL, system, text, settings, fetchImpl);
  if (!input) return null;
  const intent = ["income", "expense", "add_item"].includes(String(input.intent)) ? (input.intent as CasualRead["intent"]) : "other";
  return {
    intent,
    amount: numOrNull(input.amount),
    category: strOrNull(input.category),
    party: strOrNull(input.party),
    date: typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : null,
    mode: strOrNull(input.mode),
    itemName: strOrNull(input.item_name),
    unit: strOrNull(input.unit),
    salePrice: numOrNull(input.sale_price),
    opening: typeof input.opening_stock === "number" && input.opening_stock >= 0 ? input.opening_stock : null,
    packUnit: strOrNull(input.pack_unit),
    packSize: numOrNull(input.pack_size),
    ratePer: input.rate_per === "pack" || input.rate_per === "unit" ? input.rate_per : null,
    openUnit: strOrNull(input.opening_unit),
    reference: aiDetails(input).reference ?? null,
    bankName: aiDetails(input).bankName ?? null,
    bankType: aiDetails(input).bankType ?? null,
  };
}

export type MoneyEditRead = { correction: boolean; changes: Partial<MoneyDraft> };

/** Reads a reply to a waiting income / expense draft that the rules could not parse. */
export async function readMoneyEditWithAi(text: string, draft: MoneyDraft, categories: Record<MoneyType, string[]>, settings: AiSettings, fetchImpl: FetchLike, now: Date, workspaceCtx?: WorkspaceAiContext): Promise<MoneyEditRead | null> {
  const system = [
    "An income or expense entry is waiting for the owner's haan. The owner replied.",
    "Waiting entry: " + JSON.stringify({ type: draft.type, amount: draft.amount, category: draft.category, party: draft.party, date: draft.date, mode: draft.mode }),
    "Today is " + indiaDate(now) + ". kal = yesterday.",
    "If the reply corrects the entry ('nahi 60 tha', 'ye income hai', 'category chai nashta', 'party Ramesh nahi Suresh', 'kal ka hai'), correction true and only the changed fields.",
    "Categories: " + [...categories.EXPENSE, ...categories.INCOME].join(", ") + ".",
    "If it is a new request, correction false. Call edit_money_draft once.",
    "",
    formatFewShotBlock(["money", "confirm"], 8),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
  ].filter(Boolean).join("\n");
  const input = await callTool(EDIT_TOOL, system, text, settings, fetchImpl);
  if (!input) return null;
  const changes: Partial<MoneyDraft> = {};
  if (input.type === "INCOME" || input.type === "EXPENSE") changes.type = input.type;
  const amount = numOrNull(input.amount);
  if (amount) changes.amount = amount;
  const category = strOrNull(input.category);
  if (category) changes.category = matchCategory(category, [...categories.EXPENSE, ...categories.INCOME]) || cleanCategoryName(category);
  const party = strOrNull(input.party);
  if (party) changes.party = party;
  if (typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date)) changes.date = input.date;
  const details = aiDetails(input);
  if (details.reference) changes.reference = details.reference;
  if (details.bankName) changes.bankName = details.bankName;
  if (details.bankType) changes.bankType = details.bankType;
  if (MONEY_MODES.includes(input.mode as MoneyMode)) changes.mode = input.mode as MoneyMode;
  else if (typeof input.mode === "string" && /card|cheque|bank|neft|rtgs|imps/i.test(input.mode)) changes.mode = "Bank";
  return { correction: input.correction === true && Object.keys(changes).length > 0, changes };
}

export { isCasualIncome };

/** Payment details the model read, cleaned; the message text wins when the rules found something. */
export function aiDetails(input: Record<string, unknown>): { reference?: string; bankName?: string; bankType?: string } {
  const out: { reference?: string; bankName?: string; bankType?: string } = {};
  const ref = typeof input.reference === "string" ? input.reference.trim().replace(/\s+/g, "") : "";
  if (ref && /\d/.test(ref) && ref.length <= 40 && ref !== "null") out.reference = ref.toUpperCase();
  const bank = typeof input.bank_name === "string" ? input.bank_name.trim() : "";
  if (bank && bank !== "null") out.bankName = bank.slice(0, 60);
  if (typeof input.bank_type === "string" && ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card"].includes(input.bank_type)) out.bankType = input.bank_type;
  return out;
}


const FALLBACK_MONEY_TOOL = {
  name: "parse_money_fallback",
  description: "Decide if a natural Hinglish / typo-heavy WhatsApp message is a daily shop income or expense entry, and extract its fields.",
  input_schema: {
    type: "object",
    properties: {
      is_money_entry: { type: "boolean", description: "true ONLY when the message clearly describes a day-to-day income or expense with an amount. false for sales/purchases to parties, stock, reports, greetings, or unrelated chat." },
      type: { type: ["string", "null"], enum: ["INCOME", "EXPENSE", null] },
      amount: { type: ["number", "null"], description: "Rupees as a positive number." },
      category: { type: ["string", "null"], description: "Best matching category from the list, or short new name." },
      party: { type: ["string", "null"] },
      date: { type: ["string", "null"], description: "YYYY-MM-DD" },
      mode: { type: ["string", "null"], enum: ["Cash", "UPI", "Bank", null] },
      reference: { type: ["string", "null"] },
      bank_name: { type: ["string", "null"] },
      bank_type: { type: ["string", "null"], enum: ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card", null] },
    },
    required: ["is_money_entry"],
  },
} as const;

/**
 * AI NLU fallback for Income / Expense messages that the regex rules missed (typos, natural Hinglish).
 * Returns a MoneyDraft when AI is confident it's an income/expense entry with a valid amount, else null.
 */
export async function parseMoneyFallbackWithAi(
  text: string,
  categories: Record<MoneyType, string[]>,
  settings: AiSettings,
  fetchImpl: FetchLike,
  now: Date,
  workspaceCtx?: WorkspaceAiContext,
): Promise<{ draft: MoneyDraft; rawAiOutput: Record<string, unknown> } | null> {
  if (!aiEnabled(settings) || !text.trim() || text.length > 500) return null;
  const today = indiaDate(now);
  const system = [
    "You classify casual Indian shop owner WhatsApp messages (Hinglish, Hindi, English, often with typos).",
    "Today is " + today + " (India).",
    "Return is_money_entry=true ONLY for personal/shop income (rent received, commission, refund, interest) or daily expense (petrol, chai, bijli bill, auto, salary, repair, recharge, rent paid) that clearly mentions a rupee amount.",
    "Return is_money_entry=false for B2B sales/purchase bills, party payments/receipts, stock items, reports, questions, or greetings.",
    "Expense categories: " + categories.EXPENSE.join(", ") + ".",
    "Income categories: " + categories.INCOME.join(", ") + ".",
    "",
    formatFewShotBlock(["money", "confirm"], 10),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
    "Call parse_money_fallback once.",
  ]
    .filter(Boolean)
    .join("\n");

  const input = await callTool(FALLBACK_MONEY_TOOL, system, text, settings, fetchImpl);
  if (!input || input.is_money_entry !== true) return null;
  const type: MoneyType | null = input.type === "INCOME" || input.type === "EXPENSE" ? input.type : null;
  const amount = numOrNull(input.amount);
  if (!type || !amount) return null;
  const rawCategory = strOrNull(input.category) ?? "";
  const category = (rawCategory && (matchCategory(rawCategory, categories[type]) || cleanCategoryName(rawCategory))) || (type === "INCOME" ? "Other Income" : "Other Expense");
  const mode: MoneyMode = MONEY_MODES.includes(input.mode as MoneyMode) ? (input.mode as MoneyMode) : "Cash";
  const date = typeof input.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : today;
  const details = aiDetails(input);
  const draft: MoneyDraft = {
    type,
    amount,
    category,
    date,
    mode,
    party: strOrNull(input.party) ?? "",
    notes: text.trim().slice(0, 200),
    reference: details.reference ?? "",
    bankName: details.bankName ?? "",
    bankType: details.bankType ?? "",
  };
  return { draft, rawAiOutput: input };
}
