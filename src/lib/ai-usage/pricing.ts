/**
 * What each AI model costs, in US dollars per million tokens.
 * Source: https://www.anthropic.com/pricing (checked 16 Dec 2026). Prompt caching prices are for the 5-minute cache.
 */
export type ModelPrice = { input: number; output: number; cacheRead: number; cacheWrite: number };

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "claude-3-5-haiku": { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

/** Used for a model that is not in the table, so its cost is never shown as zero. */
export const FALLBACK_PRICE: ModelPrice = MODEL_PRICES["claude-sonnet-4-6"]!;

/** Rupees per US dollar when USD_INR_RATE is not set. */
export const DEFAULT_USD_INR = 92;

export function usdInrRate(env: Record<string, string | undefined> = process.env): number {
  const value = Number((env.USD_INR_RATE ?? "").trim());
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_USD_INR;
}

/** Finds the price for a model name, also when it carries a date suffix (claude-haiku-4-5-20251001). */
export function priceFor(model: string): { price: ModelPrice; known: boolean } {
  const name = (model ?? "").trim().toLowerCase();
  if (MODEL_PRICES[name]) return { price: MODEL_PRICES[name]!, known: true };
  const key = Object.keys(MODEL_PRICES)
    .sort((a, b) => b.length - a.length)
    .find((item) => name.startsWith(item));
  return key ? { price: MODEL_PRICES[key]!, known: true } : { price: FALLBACK_PRICE, known: false };
}

export type TokenUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

const whole = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

/** Reads the usage block of an Anthropic Messages API response. */
export function readUsage(payload: unknown): TokenUsage {
  const usage = (payload && typeof payload === "object" ? (payload as { usage?: Record<string, unknown> }).usage : undefined) ?? {};
  return {
    inputTokens: whole(usage.input_tokens),
    outputTokens: whole(usage.output_tokens),
    cacheReadTokens: whole(usage.cache_read_input_tokens),
    cacheWriteTokens: whole(usage.cache_creation_input_tokens),
  };
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Cost of one call in USD and INR. */
export function costOf(model: string, usage: TokenUsage, rate = usdInrRate()): { usd: number; inr: number; known: boolean } {
  const { price, known } = priceFor(model);
  const usd =
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000;
  return { usd: round(usd, 8), inr: round(usd * rate, 6), known };
}
