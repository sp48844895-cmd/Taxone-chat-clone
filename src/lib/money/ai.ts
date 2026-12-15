import { aiEnabled, type AiSettings, type FetchLike } from "@/lib/desk/nlu-ai";
import { indiaDate } from "@/lib/desk/nlu";

import { cleanCategoryName, matchCategory, type MoneyMode, type MoneyType } from "./categories";
import type { MoneyDraft } from "./parse";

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
      mode: { type: ["string", "null"], enum: ["Cash", "UPI", "Bank", "Card", null] },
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
): Promise<MoneyAiResult> {
  if (!aiEnabled(settings)) return { error: "ai off" };
  const system = [
    "You turn a WhatsApp message from an Indian small business owner into one income or expense entry. Messages are Hinglish, Hindi or English.",
    "Today is " + indiaDate(now) + " (India).",
    "Expense categories: " + categories.EXPENSE.join(", ") + ".",
    "Income categories: " + categories.INCOME.join(", ") + ".",
    "Never invent an amount or party. Call record_money once.",
  ].join("\n");
  let lastError = "";
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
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
  const mode = (["Cash", "UPI", "Bank", "Card"] as MoneyMode[]).includes(input.mode as MoneyMode) ? (input.mode as MoneyMode) : draft.mode;
  const amount = draft.amount || (typeof input.amount === "number" && input.amount > 0 ? input.amount : 0);
  return { ...draft, type, category: category || draft.category, party, date, mode, amount };
}
