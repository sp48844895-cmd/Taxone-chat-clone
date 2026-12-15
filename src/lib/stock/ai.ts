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
