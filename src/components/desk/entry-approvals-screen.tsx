"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The desk's legacy stylesheet zeroes padding on every element and wins over utility classes, so buttons set theirs inline. */
const PAD = { paddingInline: "0.9rem" } as const;

type Guard = { code: string; message: string };
type Intent = {
  id: string;
  seq: number;
  status: string;
  clientName: string;
  action: string;
  summary: string;
  party: string;
  amount: string;
  voucherDate: string;
  guards: Guard[];
  requestedBy: string;
  requestedByRole: string;
  decidedBy: string;
  decidedAt: string | null;
  decisionNote: string;
  error: string;
  createdAt: string;
  events: { event: string; actor: string; detail: string; at: string }[];
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Waiting",
  APPROVED: "Approved",
  APPLIED: "Saved to books",
  REJECTED: "Rejected",
  FAILED: "Could not save",
  EXPIRED: "Expired",
  CLAIMED: "Sending",
  SUBMITTED: "Sent",
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Entries held by a money guard: approve or reject them, and see what was decided before. */
export function EntryApprovalsScreen() {
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [intents, setIntents] = useState<Intent[]>([]);
  const [canApprove, setCanApprove] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async (which: "pending" | "history") => {
    try {
      const payload = await api<{ intents: Intent[]; canApprove: boolean }>("/api/intents?status=" + which);
      setIntents(payload.intents);
      setCanApprove(payload.canApprove);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not load approvals.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(tab), 0);
    return () => window.clearTimeout(timer);
  }, [tab, load]);

  async function act(intent: Intent, action: "approve" | "reject" | "retry") {
    if (action === "reject" && !(notes[intent.id] ?? "").trim()) {
      toast.error("Add a short reason so the sender knows why.");
      return;
    }
    setBusy(intent.id);
    try {
      await api("/api/intents", { method: "POST", body: JSON.stringify({ action, id: intent.id, note: notes[intent.id] ?? "" }) });
      toast.success(action === "reject" ? "Rejected. Nothing was saved." : "Approved and saved to the books.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "That did not go through.");
    } finally {
      setBusy(null);
      void load(tab);
    }
  }

  return (
    <div className="mx-auto grid max-w-3xl gap-4 px-4 py-6">
      <div>
        <h1 className="font-display text-3xl">Entry approvals</h1>
        <p className="text-sm text-muted-foreground">
          Entries that crossed a limit or looked unusual wait here. Nothing reaches the books until someone approves it.
        </p>
      </div>
      <div className="flex gap-2">
        <Button style={PAD} variant={tab === "pending" ? "default" : "outline"} size="sm" onClick={() => { setLoading(true); setTab("pending"); }}>Waiting</Button>
        <Button style={PAD} variant={tab === "history" ? "default" : "outline"} size="sm" onClick={() => { setLoading(true); setTab("history"); }}>History</Button>
      </div>
      {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {!loading && intents.length === 0 ? (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground">{tab === "pending" ? "Nothing is waiting for approval." : "No decisions yet."}</p>
      ) : null}
      {intents.map((intent) => (
        <article key={intent.id} className="grid gap-2 rounded-xl border p-4 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">
              #{intent.seq} · {intent.action.replace("_", " ")} · {intent.party || "—"}
            </p>
            <p className="font-medium tabular-nums">₹{Number(intent.amount).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</p>
          </div>
          <p className="text-xs text-muted-foreground">
            {intent.clientName} · from {intent.requestedBy || "team"}
            {intent.requestedByRole ? " (" + intent.requestedByRole.toLowerCase() + ")" : ""} · {when(intent.createdAt)} · {STATUS_LABEL[intent.status] ?? intent.status}
          </p>
          <pre className="whitespace-pre-wrap font-sans">{intent.summary}</pre>
          {intent.guards.map((guard) => (
            <p key={guard.code} className="rounded-md bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-300">{guard.message}</p>
          ))}
          {intent.error ? <p className="text-destructive">{intent.error}</p> : null}
          {intent.decidedAt ? (
            <p className="text-xs text-muted-foreground">
              {STATUS_LABEL[intent.status] ?? intent.status} by {intent.decidedBy || "—"} · {when(intent.decidedAt)}
              {intent.decisionNote ? " · " + intent.decisionNote : ""}
            </p>
          ) : null}
          {canApprove && intent.status === "PENDING" ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="max-w-xs"
                placeholder="Reason (needed to reject)"
                value={notes[intent.id] ?? ""}
                onChange={(event) => setNotes((current) => ({ ...current, [intent.id]: event.target.value }))}
              />
              <Button style={PAD} size="sm" disabled={busy === intent.id} onClick={() => void act(intent, "approve")}>Approve</Button>
              <Button style={PAD} size="sm" variant="outline" disabled={busy === intent.id} onClick={() => void act(intent, "reject")}>Reject</Button>
            </div>
          ) : null}
          {canApprove && intent.status === "FAILED" ? (
            <div>
              <Button style={PAD} size="sm" disabled={busy === intent.id} onClick={() => void act(intent, "retry")}>Try saving again</Button>
            </div>
          ) : null}
          <button type="button" className="justify-self-start text-xs text-muted-foreground underline" onClick={() => setOpen(open === intent.id ? null : intent.id)}>
            {open === intent.id ? "Hide trail" : "Show trail"}
          </button>
          {open === intent.id ? (
            <ol className="grid gap-1 border-l pl-3 text-xs text-muted-foreground">
              {intent.events.map((event, index) => (
                <li key={index}>
                  {when(event.at)} · {event.event.toLowerCase()}
                  {event.actor ? " · " + event.actor : ""}
                  {event.detail ? " · " + event.detail : ""}
                </li>
              ))}
            </ol>
          ) : null}
        </article>
      ))}
    </div>
  );
}
