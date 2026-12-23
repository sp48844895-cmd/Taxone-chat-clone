import { aiFetch } from "@/lib/ai-usage/record";
import { aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";

/**
 * Natural wording for a question the backend has already decided to ask.
 *
 * The rules decide *which* field is still missing; this only rewrites the sentence so it
 * sounds like a person, follows the user's language, and acknowledges what was just said.
 * Claude never chooses the field, never sees a save path, and anything it returns that
 * drops an option or a number from the original is discarded in favour of that original.
 */

export type AskWordingInput = {
  /** The deterministic question. Its meaning and every option in it must survive. */
  fallback: string;
  /** Field being asked, for the prompt only. */
  field: string;
  /** The rule for this voucher kind, so the tone matches what the entry actually needs. */
  guidance: string;
  /** Already-known draft facts, so the question can acknowledge them and never re-ask. */
  known: string;
  /** What the user just sent. */
  userMessage: string;
  history: { from: "customer" | "bot"; text: string }[];
};

const SYSTEM = [
  "You word one question for an Indian accounting WhatsApp bot. The app has already decided which single field to ask about.",
  "",
  "Rules:",
  "- Return ONLY the question. No greeting, no preamble, no explanation, no quotes.",
  "- One sentence. Keep it under 20 words.",
  "- Mirror the user's language and script exactly: Hinglish stays Hinglish in Latin script, Hindi stays Devanagari, English stays English.",
  "- Keep every option, number, slab and item name that appears in the original question. If the original lists GST slabs or cash/bank/credit choices, keep them.",
  "- Ask for the named field only. Never ask for anything listed under Already known.",
  "- Never invent an amount, rate, HSN code, GST rate, party or item name. Only reuse values given to you.",
  "- If the user just pushed back, sounded confused or asked why, acknowledge it in a few words first, then ask. Do not repeat a sentence you already sent.",
  "- Keep a plain, friendly shopkeeper tone. At most one emoji, usually none.",
].join("\n");

function sanitize(text: string): string {
  return text.replace(/\s+/g, " ").replace(/^["'`]+|["'`]+$/g, "").trim();
}

/** Digits and percentages the original question commits to, which the rewrite must keep. */
function significantTokens(text: string): string[] {
  return (text.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((t, i, all) => all.indexOf(t) === i);
}

export async function wordQuestion(input: AskWordingInput, options: { fetchImpl?: FetchLike } = {}): Promise<string> {
  const settings = aiSettingsFromEnv();
  if (settings.mode === "mock" || !settings.apiKey) return input.fallback;

  const history = input.history
    .slice(-6)
    .map((h) => (h.from === "customer" ? "User: " : "Bot: ") + h.text.replace(/\n/g, " | ").slice(0, 200))
    .join("\n");
  const content = [
    "Entry rule: " + input.guidance,
    "Already known (never ask for these): " + (input.known || "nothing yet"),
    "Field to ask: " + input.field,
    "Original question: " + input.fallback,
    history ? "Recent conversation:\n" + history : "",
    "<user_message>\n" + input.userMessage.slice(0, 500) + "\n</user_message>",
  ]
    .filter(Boolean)
    .join("\n\n");

  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(settings.timeoutMs || 0, 8000));
  try {
    const response = await aiFetch("message-parse", "ask-wording", fetchImpl, "https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: "claude-haiku-4-5",
        max_tokens: 120,
        temperature: 0.4,
        system: SYSTEM,
        messages: [{ role: "user", content }],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn("[ask-wording] http=" + response.status);
      return input.fallback;
    }
    const payload = (await response.json()) as { content?: { type?: string; text?: string }[] };
    const text = sanitize(payload.content?.find((b) => b?.type === "text")?.text ?? "");
    if (!text || text.length > 300) return input.fallback;
    // A rewrite that quietly drops a slab list or an amount is worse than the plain sentence.
    const required = significantTokens(input.fallback);
    if (required.some((token) => !text.includes(token))) return input.fallback;
    return text;
  } catch (err) {
    console.warn("[ask-wording] failed:", err instanceof Error ? err.message : err);
    return input.fallback;
  } finally {
    clearTimeout(timer);
  }
}
