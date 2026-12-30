import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { costOf, readUsage, usdInrRate, type TokenUsage } from "./pricing";

/**
 * Records every AI model call (tokens and cost) without ever getting in the way of the call itself.
 * A usage row never holds prompts, replies or keys: only the model, the kind of work, token counts and cost.
 *
 * The same call is also handed to a separate trace sink (see AiTraceRow) with what was sent and
 * what came back, so a wrong answer can be looked into. Traces never hold keys or file contents,
 * are kept for a limited time, and are switched off with AI_TRACE=off.
 */

export type AiKind = "message-parse" | "pdf-analyse" | "image-analyse" | "excel-analyse" | "other";

export type AiUsageContext = {
  workspaceId: string | null;
  clientId: string | null;
  /** Set when this business may not use AI right now (out of credits). Every model call in the context is then refused before it is made. */
  blocked?: boolean;
  /** Groups every model call made while handling one incoming message. Set automatically. */
  turnId?: string;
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
  return store.run({ ...context, turnId: context.turnId ?? randomUUID() }, work);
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

/** One model call as it was sent and answered. Never holds API keys or file contents. */
export type AiTraceRow = {
  workspaceId: string | null;
  clientId: string | null;
  turnId: string | null;
  kind: string;
  feature: string;
  model: string;
  /** The request body with file data replaced by a placeholder and very long texts cut. */
  request: unknown;
  /** The content blocks of the answer, or the error body. */
  response: unknown;
  /** Short text of what was asked, for lists and search. */
  inputPreview: string;
  /** Short text of what came back, for lists and search. */
  outputPreview: string;
  stopReason: string | null;
  ok: boolean;
  status: number | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
};

export type AiTraceSink = (row: AiTraceRow) => Promise<unknown>;

const traceSinkKey = Symbol.for("taxone.aiTraceSink");
const traceHolder = globalThis as unknown as { [traceSinkKey]?: AiTraceSink };

/** Where traces are saved. The server sets this to a database write; tests can hand in their own. */
export function setAiTraceSink(sink: AiTraceSink | null): void {
  traceHolder[traceSinkKey] = sink ?? undefined;
}

export function aiTraceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.AI_TRACE ?? "").trim().toLowerCase();
  return value !== "off" && value !== "false" && value !== "0";
}

const TRACE_TEXT_LIMIT = 20_000;
const PREVIEW_LIMIT = 300;

/** Copies a value for a trace: file data is dropped, very long texts are cut. */
export function scrubForTrace(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > TRACE_TEXT_LIMIT ? value.slice(0, TRACE_TEXT_LIMIT) + " …[cut, " + value.length + " characters]" : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth > 12) return "[nested too deep]";
  if (Array.isArray(value)) return value.map((item) => scrubForTrace(item, depth + 1));
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    // An image or PDF travels as { type: "base64", media_type, data }. The file itself is never kept.
    if (key === "data" && typeof item === "string" && source.type === "base64") {
      out[key] = "[file not kept, " + item.length + " base64 characters]";
    } else {
      out[key] = scrubForTrace(item, depth + 1);
    }
  }
  return out;
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const item = block as { type?: unknown; text?: unknown; input?: unknown };
      if (typeof item.text === "string") return item.text;
      if (item.type === "tool_use") return JSON.stringify(item.input ?? {});
      if (item.type === "image") return "[image]";
      if (item.type === "document") return "[document]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/** The user's own words where the prompt marks them, else the end of the last user message. */
export function inputPreviewOf(request: unknown): string {
  const messages = request && typeof request === "object" ? (request as { messages?: unknown }).messages : undefined;
  if (!Array.isArray(messages)) return "";
  const last = [...messages].reverse().find((message) => message && typeof message === "object" && (message as { role?: unknown }).role === "user");
  const text = blockText((last as { content?: unknown } | undefined)?.content).trim();
  const marked = [...text.matchAll(/<(user_message|untrusted_user_data)[^>]*>\s*([\s\S]*?)\s*<\/\1>/g)].pop();
  const picked = marked?.[2]?.trim() || text;
  return picked.length > PREVIEW_LIMIT ? (marked ? picked.slice(0, PREVIEW_LIMIT) : "…" + picked.slice(-PREVIEW_LIMIT)) : picked;
}

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return { raw: body };
  }
}

function saveTrace(kind: string, feature: string, model: string, body: string, result: { payload?: unknown; errorBody?: string; status: number | null; error: string | null }, usage: TokenUsage, started: number): void {
  const sink = traceHolder[traceSinkKey];
  if (!sink || !aiTraceEnabled()) return;
  try {
    const context = store.getStore();
    const request = scrubForTrace(parseBody(body));
    const payload = result.payload && typeof result.payload === "object" ? (result.payload as { content?: unknown; stop_reason?: unknown }) : undefined;
    const response = payload ? scrubForTrace(payload.content ?? null) : result.errorBody ? scrubForTrace(parseBody(result.errorBody)) : null;
    const output = payload ? blockText(payload.content) : (result.errorBody ?? "");
    const trace: AiTraceRow = {
      workspaceId: context?.workspaceId ?? null,
      clientId: context?.clientId ?? null,
      turnId: context?.turnId ?? null,
      kind,
      feature,
      model,
      request,
      response,
      inputPreview: inputPreviewOf(request),
      outputPreview: output.slice(0, PREVIEW_LIMIT),
      stopReason: typeof payload?.stop_reason === "string" ? payload.stop_reason : null,
      ok: result.error === null,
      status: result.status,
      error: result.error ? result.error.slice(0, 200) : null,
      inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
      durationMs: Math.max(0, Date.now() - started),
    };
    // Fire and forget, like the usage row: tracing never delays or breaks the message flow.
    Promise.resolve(sink(trace)).catch((error) => console.warn("[ai-trace] could not save trace:", error instanceof Error ? error.message : "unknown"));
  } catch (error) {
    console.warn("[ai-trace] could not save trace:", error instanceof Error ? error.message : "unknown");
  }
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
    const reason = error instanceof Error ? error.name + ": " + error.message : String(error);
    save(row(kind, feature, model, NO_TOKENS, false, reason, started));
    saveTrace(kind, feature, model, init.body, { status: null, error: reason }, NO_TOKENS, started);
    throw error;
  }
  if (!response.ok) {
    // An error answer is not billed with tokens we can see; record it as a failed call.
    save(row(kind, feature, model, NO_TOKENS, false, "HTTP " + response.status, started));
    if (!traceHolder[traceSinkKey] || !aiTraceEnabled()) return response;
    // The error body says why the model refused. It can be read only once, so
    // it is read here and handed on to the caller unchanged.
    const failed = response;
    const errorBody = await failed.text().catch(() => "");
    saveTrace(kind, feature, model, init.body, { errorBody, status: failed.status, error: "HTTP " + failed.status }, NO_TOKENS, started);
    const replay = Object.create(failed) as typeof failed;
    replay.text = async () => errorBody;
    replay.json = async () => JSON.parse(errorBody) as unknown;
    return replay;
  }
  const wrapped = Object.create(response) as typeof response;
  wrapped.json = async () => {
    const payload = await response.json();
    const used = (payload && typeof payload === "object" && typeof (payload as { model?: unknown }).model === "string" ? (payload as { model: string }).model : "") || model;
    const usage = readUsage(payload);
    save(row(kind, feature, used, usage, true, null, started));
    saveTrace(kind, feature, used, init.body, { payload, status: response.status, error: null }, usage, started);
    return payload;
  };
  return wrapped;
}
