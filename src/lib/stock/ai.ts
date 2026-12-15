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
    "Only match when it is clearly the same product (spelling mistakes, short forms, Hindi/English names, pack size words are fine). A different size or variant is a different product.",
    "Stock items: " + itemNames.slice(0, 300).join(" | "),
    "Call match_items once.",
  ].join("\n");
  const content = lines.map((line, index) => index + ": " + line.slice(0, 80)).join("\n");
  for (const model of [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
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
      unit: { type: ["string", "null"] },
      sale_price: { type: ["number", "null"] },
      purchase_price: { type: ["number", "null"] },
      opening_stock: { type: ["number", "null"] },
      low_stock: { type: ["number", "null"] },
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
      const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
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

export type StockAiRead = { intent: "add_item" | "other"; name: string | null; unit: string | null; salePrice: number | null; purchasePrice: number | null; opening: number | null; lowStock: number | null };

/** When the rules are unsure whether a message adds an item, or what the item is called. */
export async function readStockMessageWithAi(text: string, settings: AiSettings, fetchImpl: FetchLike): Promise<StockAiRead | null> {
  const system = [
    "An Indian shop owner writes to a WhatsApp stock bot in Hinglish, Hindi or English.",
    "Decide if the message asks to add / create a new item (item add karo, item bana do, naya item, stock me daal do...).",
    "Messages about a sale, purchase, payment, expense, or stock coming in / going out of an existing item are intent other.",
    "Give only the product name. Two bare numbers are sale price then opening stock. Call read_stock_message once.",
  ].join("\n");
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
  };
}

export type StockAiEdit = { correction: boolean; name: string | null; unit: string | null; salePrice: number | null; purchasePrice: number | null; opening: number | null; lowStock: number | null };

/** Reads a reply to a waiting new-item draft that the rules could not parse. */
export async function readStockEditWithAi(text: string, draft: string, settings: AiSettings, fetchImpl: FetchLike): Promise<StockAiEdit | null> {
  const system = [
    "A new stock item is waiting for the owner's haan. The owner replied.",
    "Waiting item: " + draft,
    "If the reply corrects or fills in the item (name, rate, stock, unit...), set correction true and only the changed fields.",
    "Corrections look like: 'Karo cement nahi Cement hai wo' (name is Cement), 'naam Cement', 'rate 260', 'stock 1000', 'unit bag'.",
    "If it is a different request, correction false. Call edit_item_draft once.",
  ].join("\n");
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
  };
}
