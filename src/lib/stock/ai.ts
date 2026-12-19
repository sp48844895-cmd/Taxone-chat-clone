import { formatFewShotBlock, formatWorkspaceContext, type WorkspaceAiContext } from "@/lib/ai/few-shot";
import { aiFetch } from "@/lib/ai-usage/record";
import { aiEnabled, type AiSettings, type FetchLike } from "@/lib/desk/nlu-ai";

const MODELS = ["claude-haiku-4-5", "claude-sonnet-4-6"];

const TOOL = {
  name: "match_items",
  description: "Match invoice line names to the shop's stock items.",
  input_schema: {
    type: "object",
    properties: {
      matches: {
        type: "array",
        items: {
          type: "object",
          properties: {
            line: { type: "integer", description: "Index of the invoice line, from 0." },
            item: { type: ["string", "null"], description: "Exact name of the stock item it is, or null when none is the same product." },
          },
          required: ["line", "item"],
        },
      },
    },
    required: ["matches"],
  },
} as const;

/**
 * Asks the model which stock item each unmatched invoice line is (spelling, short forms, Hindi names).
 * Returns line index -> item name; lines it is not sure about are left out.
 */
export async function matchLinesWithAi(lines: string[], itemNames: string[], settings: AiSettings, fetchImpl: FetchLike): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (!aiEnabled(settings) || !lines.length || !itemNames.length) return result;
  const system = [
    "An Indian shop owner's invoice has item lines. Match each line to the same product in their stock item list, or null.",
    "Only match when the line names exactly the same product as a stock item. Do not match a different spelling, a short form or a similar name: return null, and the shop owner will be asked.",
    "Stock items: " + itemNames.slice(0, 300).join(" | "),
    "Call match_items once.",
  ].join("\n");
  const content = lines.map((line, index) => index + ": " + line.slice(0, 80)).join("\n");
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "stock-match", fetchImpl, "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 600, temperature: 0, system, tools: [TOOL], tool_choice: { type: "tool", name: TOOL.name }, messages: [{ role: "user", content }] }),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) break;
        continue;
      }
      const payload = (await response.json()) as { content?: { type?: string; input?: { matches?: { line?: unknown; item?: unknown }[] } }[] };
      const matches = payload.content?.find((block) => block?.type === "tool_use")?.input?.matches;
      if (!Array.isArray(matches)) continue;
      for (const match of matches) {
        const line = Number(match.line);
        const name = typeof match.item === "string" ? itemNames.find((item) => item.toLowerCase() === (match.item as string).toLowerCase()) : undefined;
        if (Number.isInteger(line) && line >= 0 && line < lines.length && name) result.set(line, name);
      }
      return result;
    } catch (error) {
      console.warn("[stock] AI match failed:", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return result;
}

const READ_TOOL = {
  name: "read_stock_message",
  description: "Read a shop owner's WhatsApp message about stock items.",
  input_schema: {
    type: "object",
    properties: {
      intent: { type: "string", enum: ["add_item", "other"], description: "add_item when the owner wants to add / create a new item in stock." },
      name: { type: ["string", "null"], description: "Only the product name, without command or filler words (item, stock, add, karo, bana do, naya...)." },
      unit: { type: ["string", "null"], description: "The unit stock is kept in: kg for '1200kg, 30kg per bag', never the pack." },
      sale_price: { type: ["number", "null"] },
      purchase_price: { type: ["number", "null"] },
      opening_stock: { type: ["number", "null"] },
      low_stock: { type: ["number", "null"] },
      pack_unit: { type: ["string", "null"], description: "The bag / box / carton / packet the item is sold in, when the message gives its size ('30 kg per bag' -> bag)." },
      pack_size: { type: ["number", "null"], description: "How much unit one pack holds ('30 kg per bag' -> 30)." },
      rate_per: { type: ["string", "null"], enum: ["pack", "unit", null], description: "Whether the rate is per pack (per bag 250) or per unit (per kg 8)." },
      opening_unit: { type: ["string", "null"], description: "The unit the stock number was written in (1200kg -> kg, 40 bag -> bag)." },
    },
    required: ["intent"],
  },
} as const;

const EDIT_TOOL = {
  name: "edit_item_draft",
  description: "Read a correction to a new stock item that is waiting for confirmation.",
  input_schema: {
    type: "object",
    properties: {
      correction: { type: "boolean", description: "true when the reply changes the waiting item, false when it is a different request." },
      name: { type: ["string", "null"] },
      unit: { type: ["string", "null"] },
      sale_price: { type: ["number", "null"] },
      purchase_price: { type: ["number", "null"] },
      opening_stock: { type: ["number", "null"] },
      low_stock: { type: ["number", "null"] },
      pack_unit: { type: ["string", "null"], description: "The bag / box / carton / packet the item is sold in, when the message gives its size ('30 kg per bag' -> bag)." },
      pack_size: { type: ["number", "null"], description: "How much unit one pack holds ('30 kg per bag' -> 30)." },
      rate_per: { type: ["string", "null"], enum: ["pack", "unit", null], description: "Whether the rate is per pack (per bag 250) or per unit (per kg 8)." },
      opening_unit: { type: ["string", "null"], description: "The unit the stock number was written in (1200kg -> kg, 40 bag -> bag)." },
    },
    required: ["correction"],
  },
} as const;

async function callTool(tool: object & { name: string }, system: string, content: string, settings: AiSettings, fetchImpl: FetchLike): Promise<Record<string, unknown> | null> {
  if (!aiEnabled(settings)) return null;
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await aiFetch("message-parse", "stock-read", fetchImpl, "https://api.anthropic.com/v1/messages", {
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
      console.warn("[stock] AI read failed:", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

const numberOrNull = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const textOrNull = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : null);

type PackRead = { packUnit: string | null; packSize: number | null; ratePer: string | null; openUnit: string | null };

export type StockAiRead = { intent: "add_item" | "other"; name: string | null; unit: string | null; salePrice: number | null; purchasePrice: number | null; opening: number | null; lowStock: number | null } & PackRead;

const packRead = (input: Record<string, unknown>): PackRead => ({
  packUnit: textOrNull(input.pack_unit),
  packSize: numberOrNull(input.pack_size),
  ratePer: input.rate_per === "pack" || input.rate_per === "unit" ? input.rate_per : null,
  openUnit: textOrNull(input.opening_unit),
});

/** When the rules are unsure whether a message adds an item, or what the item is called. */
export async function readStockMessageWithAi(text: string, settings: AiSettings, fetchImpl: FetchLike, workspaceCtx?: WorkspaceAiContext): Promise<StockAiRead | null> {
  const system = [
    "An Indian shop owner writes to a WhatsApp stock bot in Hinglish, Hindi or English.",
    "Decide if the message asks to add / create a new item (item add karo, item bana do, naya item, stock me daal do...).",
    "Messages about a sale, purchase, payment, expense, or stock coming in / going out of an existing item are intent other.",
    "Give only the product name, exactly as written (do not correct spelling or capitals). Two bare numbers are sale price then opening stock. Call read_stock_message once.",
    "If the message only asks to add stock and names no product ('stock add karna hai mere ko', 'mujhe stock add karna hai', 'naya item add karna hai please'), it is intent add_item with name null. Pronouns and request words (mere, mere ko, mujhe, mujhko, hum, hume, aap, please, chahiye) are never the item name.",
    "An item can have a pack: 'Cement 1200kg, 30kg per bag, per bag 250 rupaye' is unit kg, pack_unit bag, pack_size 30, rate_per pack, sale_price 250, opening_stock 1200, opening_unit kg. Messy spacing and punctuation are normal.",
    "",
    formatFewShotBlock(["stock", "confirm"], 8),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
  ].filter(Boolean).join("\n");
  const input = await callTool(READ_TOOL, system, text, settings, fetchImpl);
  if (!input) return null;
  return {
    intent: input.intent === "add_item" ? "add_item" : "other",
    name: textOrNull(input.name),
    unit: textOrNull(input.unit),
    salePrice: numberOrNull(input.sale_price),
    purchasePrice: numberOrNull(input.purchase_price),
    opening: numberOrNull(input.opening_stock),
    lowStock: numberOrNull(input.low_stock),
    ...packRead(input),
  };
}

export type StockAiEdit = { correction: boolean; name: string | null; unit: string | null; salePrice: number | null; purchasePrice: number | null; opening: number | null; lowStock: number | null } & PackRead;

/** Reads a reply to a waiting new-item draft that the rules could not parse. */
export async function readStockEditWithAi(text: string, draft: string, settings: AiSettings, fetchImpl: FetchLike, workspaceCtx?: WorkspaceAiContext): Promise<StockAiEdit | null> {
  const system = [
    "A new stock item is waiting for the owner's haan. The owner replied.",
    "Waiting item: " + draft,
    "If the reply corrects or fills in the item (name, rate, stock, unit...), set correction true and only the changed fields.",
    "Corrections look like: 'Karo cement nahi Cement hai wo' (name is Cement), 'naam Cement', 'rate 260', 'stock 1000', 'unit bag', '30 kg ka bag' (pack_unit bag, pack_size 30, unit kg), 'rate 260 per bag' (sale_price 260, rate_per pack).",
    "If it is a different request, correction false. Call edit_item_draft once.",
    "",
    formatFewShotBlock(["stock", "confirm"], 8),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
  ].filter(Boolean).join("\n");
  const input = await callTool(EDIT_TOOL, system, text, settings, fetchImpl);
  if (!input) return null;
  return {
    correction: input.correction === true,
    name: textOrNull(input.name),
    unit: textOrNull(input.unit),
    salePrice: numberOrNull(input.sale_price),
    purchasePrice: numberOrNull(input.purchase_price),
    opening: numberOrNull(input.opening_stock),
    lowStock: numberOrNull(input.low_stock),
    ...packRead(input),
  };
}

const DRAFT_TOOL = {
  name: "read_stock_draft_reply",
  description: "Read the owner's reply while a new stock item is being created or waiting for confirmation.",
  input_schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["confirm", "cancel", "edit", "unrelated"], description: "confirm = save it as it is; cancel = drop it; edit = gives / changes item details; unrelated = a different request." },
      name: { type: ["string", "null"], description: "Item name, cleaned and title-cased, spelling corrected (bottoles / bottols -> Bottles)." },
      unit: { type: ["string", "null"], description: "Unit: pcs, kg, g, ltr, ml, box, pkt, dozen, bag, bottle, ..." },
      sale_rate: { type: ["number", "null"] },
      opening_qty: { type: ["number", "null"] },
      min_stock: { type: ["number", "null"] },
    },
    required: ["action"],
  },
} as const;

export type StockDraftReply = { action: "confirm" | "cancel" | "edit" | "unrelated"; name?: string; unit?: string; saleRate?: number; openingQty?: number; minStock?: number };

/**
 * Reads a natural Hinglish / English reply while a new item draft is open, e.g.
 * "bottoles hai per bottlers 12 rupes and i have 2000 bottols". Null when AI is off or failed,
 * so the caller falls back to the rules.
 */
export async function readStockDraftReplyWithAi(text: string, draft: string, settings: AiSettings, fetchImpl: FetchLike, workspaceCtx?: WorkspaceAiContext): Promise<StockDraftReply | null> {
  const system = [
    "An Indian shop owner is adding a new stock item on WhatsApp, writing Hinglish, Hindi or English with spelling mistakes.",
    "Current draft: " + draft,
    "Decide what the reply does: confirm (save), cancel (drop), edit (gives or changes the item name, unit, sale rate, opening stock or minimum stock), or unrelated (a different request like a sale, a report or help).",
    "Only use confirm when the reply is purely a yes, with no change: 'okay add kar do', 'ok save kar do', 'thik hai', 'haan', 'done'. 'ok rate 15 kar do' is edit (sale_rate 15), not confirm.",
    "Cancel: 'nahi', 'cancel', 'skip', 'mat karo', 'rehne do'.",
    "Examples:",
    "- 'bottoles hai per bottlers 12 rupes and i have 2000 bottols' -> edit, name Bottles, unit bottle, sale_rate 12, opening_qty 2000",
    "- 'mere paas 500 bag cement hai 350 rupaye ka' -> edit, name Cement, unit bag, sale_rate 350, opening_qty 500",
    "- 'i have 2000 bottols' -> edit, opening_qty 2000",
    "- 'bottols' -> edit, name Bottles",
    "- 'rate 15 kar do' -> edit, sale_rate 15",
    "- 'okay add kar do' -> confirm",
    "- 'nahi mat karo' -> cancel",
    "Give only fields the reply states. Call read_stock_draft_reply once.",
    "",
    formatFewShotBlock(["stock", "confirm"], 8),
    workspaceCtx ? "\nWORKSPACE CONTEXT:\n" + formatWorkspaceContext(workspaceCtx) : "",
  ].filter(Boolean).join("\n");
  const input = await callTool(DRAFT_TOOL, system, text, settings, fetchImpl);
  if (!input) return null;
  const action = input.action === "confirm" || input.action === "cancel" || input.action === "edit" ? input.action : "unrelated";
  const out: StockDraftReply = { action };
  const name = textOrNull(input.name);
  if (name) out.name = name;
  const unit = textOrNull(input.unit);
  if (unit) out.unit = unit;
  const rate = numberOrNull(input.sale_rate);
  if (rate !== null) out.saleRate = rate;
  const opening = numberOrNull(input.opening_qty);
  if (opening !== null) out.openingQty = opening;
  const min = numberOrNull(input.min_stock);
  if (min !== null) out.minStock = min;
  return out;
}
