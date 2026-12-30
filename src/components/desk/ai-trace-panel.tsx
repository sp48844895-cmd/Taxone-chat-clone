"use client";

import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { api } from "./api";
import { Panel } from "./ui-kit";

type TraceRow = {
  id: string; turnId: string | null; kind: string; feature: string; model: string;
  inputPreview: string; outputPreview: string; stopReason: string | null; ok: boolean; status: number | null; error: string | null;
  inputTokens: number; outputTokens: number; durationMs: number; createdIst: string;
  clientName: string; clientPhone: string; workspace: string;
};
type TraceList = { enabled: boolean; keptDays: number; scope: "workspace" | "all"; features: string[]; more: boolean; traces: TraceRow[] };
type Message = { role?: string; content?: unknown };
type TraceDetail = TraceRow & {
  request: { system?: unknown; messages?: Message[]; tools?: { name?: string }[]; max_tokens?: number; temperature?: number } | null;
  response: unknown;
  turn: { id: string; feature: string; model: string; ok: boolean; durationMs: number }[];
};

const int = (value: number) => value.toLocaleString("en-IN");

/** Text of a prompt part: plain text as it is, anything else as readable JSON. */
function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((block) => block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string" && (block as { type?: unknown }).type === "text")) {
    return value.map((block) => (block as { text: string }).text).join("\n\n");
  }
  return JSON.stringify(value, null, 2) ?? "";
}

function Block({ label, text }: { label: string; text: string }) {
  if (!text.trim()) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-bold text-muted-foreground">{label}</p>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-surface-low p-3 font-mono text-xs leading-relaxed">{text}</pre>
    </div>
  );
}

function Detail({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const [loaded, setLoaded] = useState<{ id: string; data?: TraceDetail; error?: string } | null>(null);

  useEffect(() => {
    let live = true;
    api<TraceDetail>("/api/ai-traces?id=" + encodeURIComponent(id))
      .then((data) => { if (live) setLoaded({ id, data }); })
      .catch((caught: unknown) => { if (live) setLoaded({ id, error: caught instanceof Error ? caught.message : "Could not load this AI call." }); });
    return () => { live = false; };
  }, [id]);

  if (loaded?.id !== id) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (loaded.error || !loaded.data) return <p className="text-sm text-destructive">{loaded.error ?? "Could not load this AI call."}</p>;
  const detail = loaded.data;
  const request = detail.request ?? {};
  const tools = (request.tools ?? []).map((tool) => tool.name).filter(Boolean).join(", ");
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {detail.model || "model unknown"} · {int(detail.inputTokens)} tokens in · {int(detail.outputTokens)} out · {int(detail.durationMs)} ms
        {detail.stopReason ? " · stopped: " + detail.stopReason : ""}{tools ? " · tools: " + tools : ""}
        {detail.error ? <span className="ml-1 text-destructive">· {detail.error}</span> : null}
      </p>
      {detail.turn.length > 1 ? (
        <p className="text-xs text-muted-foreground">
          AI calls made for the same incoming message:{" "}
          {detail.turn.map((step, index) => (
            <Fragment key={step.id}>
              {index ? " → " : ""}
              {step.id === detail.id ? <span className="font-bold text-foreground">{step.feature}</span> : <button type="button" className="underline hover:text-foreground" onClick={() => onOpen(step.id)}>{step.feature}</button>}
              {step.ok ? "" : " (failed)"}
            </Fragment>
          ))}
        </p>
      ) : null}
      <Block label="Instructions to the model (system prompt)" text={asText(request.system ?? "")} />
      {(request.messages ?? []).map((message, index) => (
        <Block key={index} label={message.role === "assistant" ? "Earlier model answer" : "Sent to the model"} text={asText(message.content ?? "")} />
      ))}
      <Block label={detail.ok ? "Model answer" : "Error from the model"} text={detail.response == null ? "" : asText(detail.response)} />
    </div>
  );
}

/** Recent AI calls with what was sent and what came back, for working out why an answer was wrong. */
export function AiTracePanel() {
  const [data, setData] = useState<TraceList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [feature, setFeature] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const path = (before?: string) =>
    "/api/ai-traces?limit=30" + (query ? "&q=" + encodeURIComponent(query) : "") + (feature ? "&feature=" + encodeURIComponent(feature) : "") + (failedOnly ? "&failed=1" : "") + (before ? "&before=" + encodeURIComponent(before) : "");

  useEffect(() => {
    let live = true;
    api<TraceList>("/api/ai-traces?limit=30" + (query ? "&q=" + encodeURIComponent(query) : "") + (feature ? "&feature=" + encodeURIComponent(feature) : "") + (failedOnly ? "&failed=1" : ""))
      .then((next) => { if (live) { setData(next); setError(null); } })
      .catch((caught: unknown) => { if (live) setError(caught instanceof Error ? caught.message : "Could not load AI traces."); });
    return () => { live = false; };
  }, [query, feature, failedOnly]);

  const loadMore = () => {
    const last = data?.traces[data.traces.length - 1];
    if (!data || !last || loadingMore) return;
    setLoadingMore(true);
    api<TraceList>(path(last.id))
      .then((next) => setData({ ...next, traces: [...data.traces, ...next.traces] }))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load more AI traces."))
      .finally(() => setLoadingMore(false));
  };

  const showWorkspace = data?.scope === "all";
  const columns = showWorkspace ? 8 : 7;
  return (
    <Panel
      title="AI request traces"
      subtitle={"What was sent to the model and what came back, call by call" + (data ? " · kept for " + data.keptDays + " days" : "") + " · open a row to see the full prompt and answer"}
    >
      <form
        className="flex flex-wrap items-center gap-2 border-b px-5 py-3"
        onSubmit={(event) => { event.preventDefault(); setOpen(null); setQuery(typed.trim()); }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Search message or answer" className="w-64 rounded-lg border bg-card py-1.5 pl-8 pr-3 text-xs" />
        </div>
        <button type="submit" className="rounded-lg border px-3 py-1.5 text-xs font-bold hover:border-primary/60">Search</button>
        <select value={feature} onChange={(event) => { setOpen(null); setFeature(event.target.value); }} className="rounded-lg border bg-card px-2 py-1.5 text-xs">
          <option value="">All readers</option>
          {(data?.features ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs font-medium">
          <input type="checkbox" checked={failedOnly} onChange={(event) => { setOpen(null); setFailedOnly(event.target.checked); }} />
          Failed only
        </label>
      </form>
      {data && !data.enabled ? <p className="border-b px-5 py-3 text-xs text-muted-foreground">Recording is switched off on this server (AI_TRACE=off). Earlier calls are still listed until they expire.</p> : null}
      {error ? <p className="px-5 py-3 text-sm text-destructive">{error}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
            <tr>
              <th className="w-8 px-2 py-3"></th>
              <th className="px-3 py-3">Time (IST)</th>
              <th className="px-3 py-3">User</th>
              {showWorkspace ? <th className="px-3 py-3">Workspace</th> : null}
              <th className="px-3 py-3">Reader</th>
              <th className="px-3 py-3">Message</th>
              <th className="px-3 py-3">Model answer</th>
              <th className="px-3 py-3 text-right">Time taken</th>
            </tr>
          </thead>
          <tbody>
            {!data && !error ? <tr><td colSpan={columns} className="px-5 py-6 text-center text-muted-foreground">Loading AI traces…</td></tr> : null}
            {data && data.traces.length === 0 ? <tr><td colSpan={columns} className="px-5 py-6 text-center text-muted-foreground">No AI calls recorded{query || feature || failedOnly ? " for this filter" : " yet. They appear here as soon as the bot reads a message with AI"}.</td></tr> : null}
            {(data?.traces ?? []).map((row) => (
              <Fragment key={row.id}>
                <tr className="cursor-pointer border-t hover:bg-surface-low/60" onClick={() => setOpen(open === row.id ? null : row.id)}>
                  <td className="px-2 py-2.5 text-muted-foreground">{open === row.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="num whitespace-nowrap px-3 py-2.5">{row.createdIst}</td>
                  <td className="px-3 py-2.5">{row.clientName || "—"}{row.clientPhone ? <span className="ml-2 text-xs text-muted-foreground">{row.clientPhone}</span> : null}</td>
                  {showWorkspace ? <td className="px-3 py-2.5">{row.workspace || "—"}</td> : null}
                  <td className="px-3 py-2.5 font-mono text-xs">{row.feature}</td>
                  <td className="max-w-[260px] truncate px-3 py-2.5" title={row.inputPreview}>{row.inputPreview || "—"}</td>
                  <td className="max-w-[300px] truncate px-3 py-2.5" title={row.outputPreview}>{row.ok ? row.outputPreview || "—" : <span className="text-destructive">{row.error ?? "failed"}</span>}</td>
                  <td className="num whitespace-nowrap px-3 py-2.5 text-right">{int(row.durationMs)} ms</td>
                </tr>
                {open === row.id ? (
                  <tr className="border-t bg-card">
                    <td colSpan={columns} className="px-5 py-4"><Detail id={row.id} onOpen={setOpen} /></td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {data?.more ? (
        <div className="border-t px-5 py-3">
          <button type="button" onClick={loadMore} disabled={loadingMore} className="rounded-lg border px-3 py-1.5 text-xs font-bold hover:border-primary/60 disabled:opacity-60">{loadingMore ? "Loading…" : "Show older calls"}</button>
        </div>
      ) : null}
      <p className="border-t px-5 py-3 text-xs text-muted-foreground">
        Files sent to the model (photos, PDFs) are not kept, only the text around them. API keys are never recorded.
      </p>
    </Panel>
  );
}
