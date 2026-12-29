import { AsyncLocalStorage } from "node:async_hooks";

import { costOf, readUsage, usdInrRate, type TokenUsage } from "./pricing";

/**
 * Records every AI model call (tokens and cost) without ever getting in the way of the call itself.
 * Prompts, replies and keys are never recorded: only the model, the kind of work, token counts and cost.
 */

export type AiKind = "message-parse" | "pdf-analyse" | "image-analyse" | "excel-analyse" | "other";

export type AiUsageContext = {
  workspaceId: string | null;
  clientId: string | null;
  /** Set when this business may not use AI right now (out of credits). Every model call in the context is then refused before it is made. */
  blocked?: boolean;
};

export type AiUsageRow = {
  workspaceId: string | null;
  clientId: string | null;
  provider: string;
  model: string;
  kind: string;
  feature: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costInr: number;
  usdInrRate: number;
  ok: boolean;
  error: string | null;
  durationMs: number;
};

export type AiUsageSink = (row: AiUsageRow) => Promise<unknown>;

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

const store = new AsyncLocalStorage<AiUsageContext>();
const sinkKey = Symbol.for("taxone.aiUsageSink");
const holder = globalThis as unknown as { [sinkKey]?: AiUsageSink };

/** Where rows are saved. The server sets this to a database write; tests can hand in their own. */
export function setAiUsageSink(sink: AiUsageSink | null): void {
  holder[sinkKey] = sink ?? undefined;
}

/** Runs the handling of one incoming message, so the AI calls inside it know the workspace and client. */
export function withAiUsageContext<T>(context: AiUsageContext, work: () => Promise<T>): Promise<T> {
  return store.run(context, work);
}

export function aiUsageContext(): AiUsageContext | undefined {
  return store.getStore();
}

/** The kind of work a document read is, from what was sent to the model (mime type for files). */
export function documentKind(input: { doc?: { type: string; media_type: string } | null; sheetText?: string }): AiKind {
  if (!input.doc) return "excel-analyse";
  const mime = (input.doc.media_type ?? "").toLowerCase();
  if (mime === "application/pdf" || input.doc.type === "document") return "pdf-analyse";
  if (mime.startsWith("image/") || input.doc.type === "image") return "image-analyse";
  return "other";
}

function modelOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { model?: unknown };
    return typeof parsed.model === "string" ? parsed.model : "";
  } catch {
    return "";
  }
}

function save(row: AiUsageRow): void {
  const sink = holder[sinkKey];
  if (!sink) return;
  // Fire and forget: the message flow never waits for, or fails because of, the usage write.
  try {
    Promise.resolve(sink(row)).catch((error) => console.warn("[ai-usage] could not save usage:", error instanceof Error ? error.message : "unknown"));
  } catch (error) {
    console.warn("[ai-usage] could not save usage:", error instanceof Error ? error.message : "unknown");
  }
}

function row(kind: string, feature: string, model: string, usage: TokenUsage, ok: boolean, error: string | null, started: number): AiUsageRow {
  const rate = usdInrRate();
  const cost = costOf(model, usage, rate);
  const context = store.getStore();
  return {
    workspaceId: context?.workspaceId ?? null,
    clientId: context?.clientId ?? null,
    provider: "anthropic",
    model,
    kind,
    feature,
    ...usage,
    costUsd: cost.usd,
    costInr: cost.inr,
    usdInrRate: rate,
    ok,
    error: error ? error.slice(0, 200) : null,
    durationMs: Math.max(0, Date.now() - started),
  };
}

const NO_TOKENS: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/**
 * Calls the model like fetchImpl does and records the call's tokens and cost.
 * Each try of a model (including a fallback to another model) is one recorded call.
 */
export async function aiFetch(kind: AiKind, feature: string, fetchImpl: FetchLike, url: string, init: Parameters<FetchLike>[1]): Promise<Awaited<ReturnType<FetchLike>>> {
  // Every model call in the app comes through here, so this is the one place
  // that can guarantee none is made for a business that has run out. Callers
  // already treat a failed response as "AI unavailable" and fall back.
  if (store.getStore()?.blocked) {
    return { ok: false, status: 402, json: async () => ({ error: "AI credits exhausted" }), text: async () => "AI credits exhausted" };
  }
  const model = modelOf(init.body);
  const started = Date.now();
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    save(row(kind, feature, model, NO_TOKENS, false, error instanceof Error ? error.name + ": " + error.message : String(error), started));
    throw error;
  }
  if (!response.ok) {
    // An error answer is not billed with tokens we can see; record it as a failed call.
    save(row(kind, feature, model, NO_TOKENS, false, "HTTP " + response.status, started));
    return response;
  }
  const wrapped = Object.create(response) as typeof response;
  wrapped.json = async () => {
    const payload = await response.json();
    const used = (payload && typeof payload === "object" && typeof (payload as { model?: unknown }).model === "string" ? (payload as { model: string }).model : "") || model;
    save(row(kind, feature, used, readUsage(payload), true, null, started));
    return payload;
  };
  return wrapped;
}
