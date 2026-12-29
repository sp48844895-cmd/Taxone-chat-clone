"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { Button } from "@/components/ui/button";

/** The desk's legacy stylesheet zeroes padding on every element and wins over utility classes, so buttons set theirs inline. */
const PAD = { paddingInline: "0.9rem" } as const;

type ClientRow = { id: string; name: string };
type Buckets = { d0_30: number; d31_60: number; d61_90: number; d90plus: number; totalPaise: number; daysOverdue: number };
type Row = { partyId: string; party: string; phone: string; remindersAllowed: boolean; optedOut: boolean; buckets: Buckets; lastSentOn: string; skip: string };
type Overview = {
  rows: Row[];
  totals: Buckets;
  canSend: boolean;
  pending: { id: string; seq: number; reminders: { party: string; amountPaise: number; daysOverdue: number }[] } | null;
  recent: { party: string; amountPaise: number; status: string; error: string; at: string }[];
};

/** The legacy stylesheet also strips padding from table footer cells. */
const FOOT = { padding: "0.5rem" } as const;

const rupees = (paise: number) => (paise ? "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 }) : "");

/** Who owes the business and for how long, and payment reminders that go out only after someone approves the list. */
export function CollectionsScreen() {
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [clientId, setClientId] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    try {
      setData(await api<Overview>("/api/collections?clientId=" + id));
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not load collections.");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<{ clients: ClientRow[] }>("/api/clients")
        .then((payload) => {
          setClients(payload.clients);
          const first = payload.clients[0]?.id ?? "";
          setClientId(first);
          void load(first);
        })
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      await api("/api/collections", { method: "POST", body: JSON.stringify({ clientId, ...body }) });
      toast.success(done);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "That did not go through.");
    } finally {
      setBusy(false);
      void load(clientId);
    }
  }

  const cell = "px-2 py-1 text-right tabular-nums";
  return (
    <div className="mx-auto grid max-w-5xl gap-4 px-4 py-6 text-sm">
      <div>
        <h1 className="font-display text-3xl">Collections</h1>
        <p className="text-muted-foreground">
          What customers owe, by the age of each unpaid bill. A WhatsApp reminder goes only to a customer who has agreed to get them, and only after
          you approve the list.
        </p>
      </div>
      <label className="grid max-w-xs gap-1">Books of
        <select className="h-9 rounded-md border bg-background px-2" value={clientId} onChange={(event) => { setClientId(event.target.value); void load(event.target.value); }}>
          {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select>
      </label>

      {data ? (
        <>
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[720px]">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="px-2 py-2 text-left font-normal">Customer</th>
                  <th className={cell + " font-normal"}>0–30 d</th><th className={cell + " font-normal"}>31–60 d</th><th className={cell + " font-normal"}>61–90 d</th><th className={cell + " font-normal"}>90+ d</th>
                  <th className={cell + " font-normal"}>Total</th>
                  <th className="px-2 py-2 text-left font-normal">Reminders</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.party} className="border-t align-top">
                    <td className="px-2 py-2">
                      <p className="font-medium">{row.party}</p>
                      <p className="text-xs text-muted-foreground">{row.phone || "no phone"}{row.lastSentOn ? " · reminded " + row.lastSentOn : ""}</p>
                    </td>
                    <td className={cell}>{rupees(row.buckets.d0_30)}</td><td className={cell}>{rupees(row.buckets.d31_60)}</td><td className={cell}>{rupees(row.buckets.d61_90)}</td><td className={cell}>{rupees(row.buckets.d90plus)}</td>
                    <td className={cell + " font-medium"}>{rupees(row.buckets.totalPaise)}</td>
                    <td className="px-2 py-2">
                      {row.optedOut ? (
                        <span className="text-muted-foreground">Replied STOP</span>
                      ) : row.partyId && data.canSend ? (
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={row.remindersAllowed} disabled={busy} onChange={(event) => void act({ action: "allow", partyId: row.partyId, allowed: event.target.checked }, event.target.checked ? "Reminders on for " + row.party : "Reminders off for " + row.party)} />
                          Agreed to reminders
                        </label>
                      ) : null}
                      {row.skip && !row.optedOut ? <p className="text-xs text-muted-foreground">{row.skip}</p> : null}
                    </td>
                  </tr>
                ))}
                {data.rows.length === 0 ? <tr><td className="px-2 py-3 text-muted-foreground" colSpan={7}>Nobody owes anything right now.</td></tr> : null}
              </tbody>
              {data.rows.length ? (
                <tfoot className="border-t font-medium">
                  <tr><td style={FOOT}>Total</td><td className={cell} style={FOOT}>{rupees(data.totals.d0_30)}</td><td className={cell} style={FOOT}>{rupees(data.totals.d31_60)}</td><td className={cell} style={FOOT}>{rupees(data.totals.d61_90)}</td><td className={cell} style={FOOT}>{rupees(data.totals.d90plus)}</td><td className={cell} style={FOOT}>{rupees(data.totals.totalPaise)}</td><td /></tr>
                </tfoot>
              ) : null}
            </table>
          </div>

          {data.canSend ? (
            <section className="grid gap-2 rounded-xl border" style={{ padding: "0.9rem" }}>
              <h2 className="font-medium">Send reminders</h2>
              {data.pending ? (
                <>
                  <p>List #{data.pending.seq} is ready. Nothing has been sent yet.</p>
                  <ul>
                    {data.pending.reminders.map((row) => <li key={row.party}>{row.party} · {rupees(row.amountPaise)} · {row.daysOverdue} days</li>)}
                    {data.pending.reminders.length === 0 ? <li className="text-muted-foreground">Nobody qualifies right now.</li> : null}
                  </ul>
                  <div className="flex gap-2">
                    <Button style={PAD} disabled={busy || data.pending.reminders.length === 0} onClick={() => void act({ action: "send", batchId: data.pending!.id }, "Reminders sent.")}>Send {data.pending.reminders.length} reminder(s)</Button>
                    <Button style={PAD} variant="outline" disabled={busy} onClick={() => void act({ action: "cancel", batchId: data.pending!.id }, "Cancelled. Nothing was sent.")}>Cancel</Button>
                  </div>
                </>
              ) : (
                <div>
                  <Button style={PAD} disabled={busy} onClick={() => void act({ action: "prepare" }, "List prepared. Check it, then send.")}>Prepare the list</Button>
                </div>
              )}
            </section>
          ) : null}

          {data.recent.length ? (
            <section className="grid gap-1">
              <h2 className="font-medium">Recent reminders</h2>
              {data.recent.map((row, index) => (
                <p key={index} className="text-muted-foreground">{new Date(row.at).toLocaleString("en-IN")} · {row.party} · {rupees(row.amountPaise)} · {row.status === "SENT" ? "sent" : "failed: " + row.error}</p>
              ))}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
