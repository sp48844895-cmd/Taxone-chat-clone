"use client";

import { Coins, Download, FileImage, FileText, MessageSquare, Reply } from "lucide-react";
import { useEffect, useState } from "react";

import { AiTracePanel } from "./ai-trace-panel";
import { api } from "./api";
import { Page, Panel, StatCard } from "./ui-kit";

type Totals = { calls: number; failed: number; inputTokens: number; outputTokens: number; tokens: number; usd: number; inr: number };
type KindRow = { kind: string; label: string; count: number; calls: number; avgTokens: number; avgUsd: number; avgInr: number; totalUsd: number; totalInr: number; failed: number; aiWritten: boolean };
type Group = Totals & { key: string; name?: string; avgUsd: number; avgInr: number };
type Range = "all" | "today" | "week" | "month" | "30d";
type UserRow = {
  key: string; name: string; phone: string; workspace: string; calls: number; failed: number;
  kinds: { "message-parse": number; "pdf-analyse": number; "image-analyse": number; "excel-analyse": number; other: number };
  replies: number; inputTokens: number; outputTokens: number; usd: number; inr: number; avgUsd: number; avgInr: number; lastUsedAt: string; lastUsedIst: string;
};
type UserSort = "inr" | "calls" | "avgInr" | "inputTokens" | "outputTokens" | "lastUsedAt" | "name";
const RANGES: [Range, string][] = [["today", "Today"], ["week", "Last 7 days"], ["month", "This month"], ["30d", "Last 30 days"], ["all", "All time"]];
type TrainingStats = { total: number; verified: number; edited: number; byFlow: Record<string, number> };
type Summary = {
  rate: number;
  range: Range;
  rangeLabel: string;
  users: UserRow[];
  scope: "workspace" | "all";
  periods: { today: Totals; week: Totals; month: Totals; all: Totals };
  kinds: KindRow[];
  perIncomingMessage: { count: number; avgUsd: number; avgInr: number };
  perBotReply: { count: number; avgUsd: number; avgInr: number };
  models: Group[];
  features: Group[];
  clients: Group[];
  days: (Totals & { date: string })[];
};

const usd = (value: number) => "$" + (value === 0 ? "0" : value < 0.01 ? value.toFixed(6) : value.toFixed(4));
const inr = (value: number) => "₹" + (value === 0 ? "0" : value < 1 ? value.toFixed(4) : value.toFixed(2));
const int = (value: number) => value.toLocaleString("en-IN");

function Th({ children, right = false }: { children: React.ReactNode; right?: boolean }) {
  return <th className={"px-3 py-3 " + (right ? "text-right" : "")}>{children}</th>;
}
function Td({ children, right = false }: { children: React.ReactNode; right?: boolean }) {
  return <td className={"num px-3 py-2.5 " + (right ? "text-right" : "")}>{children}</td>;
}

function UserTable({ rows, showWorkspace, rangeLabel }: { rows: UserRow[]; showWorkspace: boolean; rangeLabel: string }) {
  const [sort, setSort] = useState<UserSort>("inr");
  const [desc, setDesc] = useState(true);
  const sorted = [...rows].sort((a, b) => {
    const result = sort === "name" ? a.name.localeCompare(b.name) : sort === "lastUsedAt" ? a.lastUsedAt.localeCompare(b.lastUsedAt) : a[sort] - b[sort];
    return desc ? -result : result;
  });
  const pick = (key: UserSort) => {
    if (key === sort) setDesc(!desc);
    else { setSort(key); setDesc(key !== "name"); }
  };
  const arrow = (key: UserSort) => (sort === key ? (desc ? " ↓" : " ↑") : "");
  const head = (key: UserSort, label: string, right = true) => (
    <th className={"px-3 py-3 " + (right ? "text-right" : "")}>
      <button type="button" className="font-bold hover:text-foreground" onClick={() => pick(key)}>{label}{arrow(key)}</button>
    </th>
  );
  const hasOther = rows.some((row) => row.kinds.other);
  const columns = 13 + (showWorkspace ? 1 : 0) + (hasOther ? 1 : 0);
  return (
    <Panel title="User-wise analysis" subtitle={"Each WhatsApp user (client) whose messages or files caused AI calls · " + rangeLabel + " · click a column heading to sort"}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1100px] text-left text-sm">
          <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
            <tr>
              {head("name", "User", false)}
              {showWorkspace ? <Th>Workspace</Th> : null}
              <Th right>Messages</Th><Th right>PDF</Th><Th right>Image</Th><Th right>Excel</Th>
              {hasOther ? <Th right>Other</Th> : null}
              <Th right>Replies</Th>
              {head("calls", "AI calls")}
              {head("inputTokens", "Input tokens")}
              {head("outputTokens", "Output tokens")}
              {head("inr", "Total ₹")}
              <Th right>Total $</Th>
              {head("avgInr", "Avg ₹ / call")}
              <Th right>Avg $ / call</Th>
              {head("lastUsedAt", "Last used (IST)")}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? <tr><td colSpan={columns} className="px-5 py-6 text-center text-muted-foreground">No AI calls in this period.</td></tr> : null}
            {sorted.map((row) => (
              <tr key={row.key} className="border-t">
                <td className="px-3 py-2.5"><span className="font-medium">{row.name}</span>{row.phone ? <span className="ml-2 text-xs text-muted-foreground">{row.phone}</span> : null}{row.failed ? <span className="ml-2 text-xs text-destructive">{row.failed} failed</span> : null}</td>
                {showWorkspace ? <td className="px-3 py-2.5">{row.workspace || "—"}</td> : null}
                <Td right>{int(row.kinds["message-parse"])}</Td><Td right>{int(row.kinds["pdf-analyse"])}</Td><Td right>{int(row.kinds["image-analyse"])}</Td><Td right>{int(row.kinds["excel-analyse"])}</Td>
                {hasOther ? <Td right>{int(row.kinds.other)}</Td> : null}
                <Td right>{int(row.replies)}</Td>
                <Td right>{int(row.calls)}</Td>
                <Td right>{int(row.inputTokens)}</Td><Td right>{int(row.outputTokens)}</Td>
                <Td right>{inr(row.inr)}</Td><Td right>{usd(row.usd)}</Td>
                <Td right>{inr(row.avgInr)}</Td><Td right>{usd(row.avgUsd)}</Td>
                <Td right>{row.lastUsedIst}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t px-5 py-3 text-xs text-muted-foreground">
        Messages, PDF, Image and Excel are the AI calls of that kind for the user. Replies are the bot messages sent to that user; bot replies are fixed text, so they add no AI cost.
      </p>
    </Panel>
  );
}

function GroupTable({ title, subtitle, rows, nameHeader }: { title: string; subtitle?: string; rows: Group[]; nameHeader: string }) {
  return (
    <Panel title={title} subtitle={subtitle}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
            <tr><Th>{nameHeader}</Th><Th right>Calls</Th><Th right>Tokens</Th><Th right>Avg ₹</Th><Th right>Avg $</Th><Th right>Total ₹</Th><Th right>Total $</Th></tr>
          </thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={7} className="px-5 py-6 text-center text-muted-foreground">No AI calls yet.</td></tr> : null}
            {rows.map((row) => (
              <tr key={row.key} className="border-t">
                <td className="px-3 py-2.5">{row.name ?? row.key}{row.failed ? <span className="ml-2 text-xs text-destructive">{row.failed} failed</span> : null}</td>
                <Td right>{int(row.calls)}</Td><Td right>{int(row.tokens)}</Td><Td right>{inr(row.avgInr)}</Td><Td right>{usd(row.avgUsd)}</Td><Td right>{inr(row.inr)}</Td><Td right>{usd(row.usd)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function AiUsageScreen() {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("all");
  const [training, setTraining] = useState<TrainingStats | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api<Summary>("/api/ai-usage?range=" + range)
        .then((next) => { if (live) { setData(next); setError(null); } })
        .catch((caught: unknown) => { if (live) setError(caught instanceof Error ? caught.message : "Could not load AI usage."); });
    load();
    api<TrainingStats>("/api/ai-training/export?format=stats")
      .then((stats) => { if (live) setTraining(stats); })
      .catch(() => {});
    const timer = window.setInterval(load, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [range]);

  if (error && !data) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  if (!data) return <Page><p className="text-sm text-muted-foreground">Loading AI usage…</p></Page>;

  const periods: [string, Totals][] = [["Today", data.periods.today], ["Last 7 days", data.periods.week], ["This month", data.periods.month], ["All time", data.periods.all]];
  const maxDay = Math.max(...data.days.map((day) => day.inr), 0);
  const kind = (name: string) => data.kinds.find((row) => row.kind === name);

  return (
    <Page wide>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-muted-foreground">Period</span>
        {RANGES.map(([key, label]) => (
          <button key={key} type="button" onClick={() => setRange(key)} className={"rounded-lg border px-3 py-1.5 text-xs font-bold " + (range === key ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-primary/60")}>
            {label}
          </button>
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        Cost of every AI model call, from the tokens Anthropic reports for each call. Dollar to rupee rate used: ₹{data.rate} per $1
        {data.scope === "all" ? " · all workspaces" : ""}. Days are India time.
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {periods.map(([label, total]) => (
          <StatCard key={label} label={label} value={inr(total.inr)} hint={usd(total.usd) + " · " + int(total.calls) + " calls · " + int(total.tokens) + " tokens" + (total.failed ? " · " + total.failed + " failed" : "")} icon={Coins} />
        ))}
      </div>


      <Panel
        title="Fine-Tuning Dataset"
        subtitle="Verified & user-corrected WhatsApp messages logged automatically for chat fine-tuning (.jsonl)"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold">
              {training ? int(training.verified) + " verified examples" : "Loading dataset stats…"}
              {training && training.edited > 0 ? <span className="ml-2 text-xs font-normal text-muted-foreground">({int(training.edited)} user-corrected)</span> : null}
            </p>
            <p className="text-xs text-muted-foreground">
              {training && Object.keys(training.byFlow).length > 0
                ? Object.entries(training.byFlow).map(([flow, count]) => flow + ": " + int(count)).join(" · ")
                : "Examples are captured automatically whenever a user confirms or edits a voucher, stock, or income/expense draft on WhatsApp."}
            </p>
          </div>
          <a
            href="/api/ai-training/export"
            download
            className="inline-flex items-center gap-2 rounded-lg border border-primary bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:opacity-90"
          >
            <Download className="h-3.5 w-3.5" />
            Export Training Data (.jsonl)
          </a>
        </div>
      </Panel>

      <Panel title="Cost per type of work" subtitle={"Average and total cost of each kind of AI work · " + data.rangeLabel}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
              <tr><Th>Kind</Th><Th right>Count</Th><Th right>Avg tokens</Th><Th right>Avg ₹</Th><Th right>Avg $</Th><Th right>Total ₹</Th><Th right>Total $</Th></tr>
            </thead>
            <tbody>
              {data.kinds.map((row) => (
                <tr key={row.kind} className="border-t">
                  <td className="px-3 py-2.5"><span className="font-medium">{row.label}</span> <span className="ml-1 font-mono text-xs text-muted-foreground">{row.kind}</span>{row.failed ? <span className="ml-2 text-xs text-destructive">{row.failed} failed</span> : null}</td>
                  <Td right>{int(row.count)}</Td>
                  <Td right>{row.aiWritten ? int(row.avgTokens) : "0"}</Td>
                  <Td right>{inr(row.avgInr)}</Td>
                  <Td right>{usd(row.avgUsd)}</Td>
                  <Td right>{inr(row.totalInr)}</Td>
                  <Td right>{usd(row.totalUsd)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t px-5 py-3 text-xs text-muted-foreground">
          Count is the number of AI calls of that kind (a retry with another model counts as its own call). Bot replies are written by the app from fixed text, so no AI model is called for a reply and the reply cost is ₹0.
        </p>
      </Panel>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Per incoming message" value={inr(kind("message-parse")?.avgInr ?? 0)} hint={usd(kind("message-parse")?.avgUsd ?? 0) + " per message read by AI"} icon={MessageSquare} tone="info" />
        <StatCard label="Per bot reply" value="₹0" hint="$0 · replies use no AI" icon={Reply} tone="whatsapp" />
        <StatCard label="Per PDF analysed" value={inr(kind("pdf-analyse")?.avgInr ?? 0)} hint={usd(kind("pdf-analyse")?.avgUsd ?? 0) + " · " + int(kind("pdf-analyse")?.count ?? 0) + " PDFs"} icon={FileText} tone="warning" />
        <StatCard label="Per image analysed" value={inr(kind("image-analyse")?.avgInr ?? 0)} hint={usd(kind("image-analyse")?.avgUsd ?? 0) + " · " + int(kind("image-analyse")?.count ?? 0) + " images"} icon={FileImage} tone="primary" />
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">
        All AI cost divided by all incoming WhatsApp messages ({int(data.perIncomingMessage.count)}): {inr(data.perIncomingMessage.avgInr)} ({usd(data.perIncomingMessage.avgUsd)}) per incoming message.
      </p>

      <Panel title="Daily AI cost" subtitle="Last 30 days">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
              <tr><Th>Date</Th><th className="w-1/3 px-3 py-3"></th><Th right>Calls</Th><Th right>Tokens</Th><Th right>₹</Th><Th right>$</Th></tr>
            </thead>
            <tbody>
              {[...data.days].reverse().map((day) => (
                <tr key={day.date} className="border-t">
                  <td className="num px-3 py-2">{day.date}</td>
                  <td className="px-3 py-2"><div className="h-2 rounded bg-primary/70" style={{ width: (maxDay ? Math.max(day.inr ? 2 : 0, (day.inr / maxDay) * 100) : 0) + "%" }} /></td>
                  <Td right>{int(day.calls)}</Td><Td right>{int(day.tokens)}</Td><Td right>{inr(day.inr)}</Td><Td right>{usd(day.usd)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <GroupTable title="By model" rows={data.models} nameHeader="Model" />
        <GroupTable title="By reader" subtitle="Which part of the app made the call" rows={data.features} nameHeader="Reader" />
      </div>
      <UserTable rows={data.users} showWorkspace={data.scope === "all"} rangeLabel={data.rangeLabel} />
      <AiTracePanel />
    </Page>
  );
}
