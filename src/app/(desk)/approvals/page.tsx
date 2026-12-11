"use client";

import { MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { PasswordReveal, welcomeNote, type Revealed } from "@/components/desk/password-reveal";
import { Page } from "@/components/desk/ui-kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "cn";

type Row = {
  phone: string;
  phoneDisplay: string;
  profileName: string;
  status: "PENDING" | "BLOCKED";
  firstAt: string;
  lastAt: string;
  messages: { id: string; body: string; createdAt: string }[];
};
type Payload = { pending: Row[]; blocked: Row[] };
type Created = { name: string; login: string; password: string; replayed: number; welcome: string };

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });
}

export default function ApprovalsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"pending" | "blocked">("pending");
  const [names, setNames] = useState<Record<string, string>>({});
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Payload>("/api/approvals")
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load approvals."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function act(row: Row, action: "approve" | "block" | "unblock") {
    if (action === "block" && !window.confirm("Reject " + row.phoneDisplay + "? Their messages are deleted and the number stays blocked.")) {
      return;
    }
    setBusy(row.phone);
    try {
      const body =
        action === "approve"
          ? { action, phone: row.phone, name: names[row.phone] ?? row.profileName, email: emails[row.phone] ?? "" }
          : { action, phone: row.phone };
      const next = await api<Payload & { created?: Created }>("/api/approvals", { method: "POST", body: JSON.stringify(body) });
      setData({ pending: next.pending, blocked: next.blocked });
      if (next.created) {
        setRevealed({
          title: next.created.name,
          login: next.created.login,
          password: next.created.password,
          note: welcomeNote(next.created.welcome, next.created.replayed),
        });
        toast.success("Approved. The customer account is ready.");
      } else {
        toast.success(action === "block" ? "Number rejected." : "Number moved back to pending.");
      }
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not update the number.");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  const rows = tab === "pending" ? data?.pending ?? [] : data?.blocked ?? [];
  return (
    <Page>
      {revealed ? <PasswordReveal value={revealed} onClose={() => setRevealed(null)} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border bg-card p-1">
          {(["pending", "blocked"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn("flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-bold", tab === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
            >
              {key === "pending" ? "Pending" : "Rejected"}
              <span className={cn("rounded-full px-1.5 text-[11px]", tab === key ? "bg-primary-foreground/20" : "bg-secondary")}>{(key === "pending" ? data?.pending.length : data?.blocked.length) ?? 0}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">Held messages are moved into the books automatically once a number is approved.</p>
      </div>
      {!data ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {data && rows.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          {tab === "pending" ? "No numbers waiting for approval." : "No rejected numbers."}
        </div>
      ) : null}
      {tab === "pending"
        ? rows.map((row) => (
            <section key={row.phone} className="rounded-xl border bg-card">
              <header className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-whatsapp-container text-on-whatsapp-container"><MessageCircle className="size-5" /></span>
                  <div>
                    <h2 className="font-display text-xl font-semibold leading-tight">{row.profileName || "Unknown name"} <span className="font-sans text-sm font-normal text-muted-foreground">(WhatsApp)</span></h2>
                    <p className="font-mono text-[13px] text-muted-foreground">{row.phoneDisplay} · First seen {when(row.firstAt)}</p>
                  </div>
                </div>
                <Badge variant="warning">{row.messages.length} held</Badge>
              </header>
              <div className="grid gap-4 px-5 py-4">
                <div>
                  <p className="text-[11px] font-bold tracking-[0.3px] text-muted-foreground uppercase">Recent held messages</p>
                  <ul className="mt-2 grid gap-2 rounded-lg bg-surface-low p-3">
                    {row.messages.slice(-5).map((message) => (
                      <li key={message.id} className="w-fit max-w-full rounded-lg rounded-tl-none bg-bubble-in px-3 py-2 text-sm whitespace-pre-wrap shadow-xs">
                        {message.body ? "“" + message.body + "”" : "(no text)"}
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">{when(message.createdAt)}</span>
                      </li>
                    ))}
                    {row.messages.length === 0 ? <li className="text-sm text-muted-foreground">No messages kept.</li> : null}
                    {row.messages.length > 5 ? <li className="text-xs text-muted-foreground">{row.messages.length - 5} older messages</li> : null}
                  </ul>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1.5 text-xs font-bold">
                    Firm / Customer Name
                    <Input value={names[row.phone] ?? row.profileName} placeholder={row.phoneDisplay} onChange={(event) => setNames((current) => ({ ...current, [row.phone]: event.target.value }))} className="h-10 bg-card font-normal" />
                  </label>
                  <label className="grid gap-1.5 text-xs font-bold">
                    Login Email (optional)
                    <Input type="email" value={emails[row.phone] ?? ""} placeholder="They can also sign in with the number" onChange={(event) => setEmails((current) => ({ ...current, [row.phone]: event.target.value }))} className="h-10 bg-card font-normal" />
                  </label>
                </div>
              </div>
              <footer className="flex justify-end gap-2 border-t bg-surface-low px-5 py-3">
                <Button variant="outline" disabled={busy === row.phone} onClick={() => void act(row, "block")}>Reject</Button>
                <Button disabled={busy === row.phone} onClick={() => void act(row, "approve")}>{busy === row.phone ? "Working…" : "Approve & Create Login"}</Button>
              </footer>
            </section>
          ))
        : rows.map((row) => (
            <section key={row.phone} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4">
              <div>
                <h2 className="font-display text-xl font-semibold leading-tight">{row.profileName || "Unknown name"}</h2>
                <p className="font-mono text-[13px] text-muted-foreground">{row.phoneDisplay} · Rejected {when(row.lastAt)}</p>
              </div>
              <Button variant="outline" disabled={busy === row.phone} onClick={() => void act(row, "unblock")}>Unblock</Button>
            </section>
          ))}
    </Page>
  );
}
