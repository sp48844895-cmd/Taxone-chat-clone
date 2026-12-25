"use client";

import { ArrowLeft, FileDown, FileSpreadsheet } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { api } from "@/components/desk/api";
import { booksHref } from "@/lib/app-route";
import { Page, StatCard, StatusBadge, inr, kindLabel, shortDate } from "@/components/desk/ui-kit";
import { balanceLabel } from "@/lib/desk/party-ledger";
import { ArrowDownLeft, ArrowUpRight, Receipt, ShoppingCart, Wallet } from "lucide-react";

type Row = { id: string; date: string; kind: string; number: string; debit: number; credit: number; gst: number; balance: number; status: string };
type Ledger = {
  party: { id: string; name: string; gstin: string; phone: string; email: string; sales: number; purchases: number; payments: number; receipts: number; net: number; entries: number; lastDate: string };
  client: { id: string; name: string };
  rows: Row[];
  closing: number;
  opening?: number;
};

const TABS = [["", "All"], ["SALES", "Sales"], ["PURCHASE", "Purchase"], ["PAYMENT", "Payment"], ["RECEIPT", "Receipt"]] as const;

export default function LedgerView() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = decodeURIComponent(params.id);
  const [kind, setKind] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams();
      if (kind) query.set("kind", kind);
      if (from) query.set("from", from);
      if (to) query.set("to", to);
      api<Ledger>("/api/parties/" + encodeURIComponent(id) + "/ledger" + (query.size ? "?" + query.toString() : ""))
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load the party."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [id, kind, from, to]);

  if (error) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  if (!data) return <Page><p className="text-sm text-muted-foreground">Loading…</p></Page>;
  const p = data.party;
  const base = "/api/parties/" + encodeURIComponent(id) + "/ledger";
  const q = (kind ? "&kind=" + kind : "") + (from ? "&from=" + from : "") + (to ? "&to=" + to : "");
  const balanceTone = data.closing > 0.004 ? "text-primary" : data.closing < -0.004 ? "text-warning" : "";
  return (
    <Page wide>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Button variant="outline" size="icon" onClick={() => router.push("/parties")} aria-label="Back to parties"><ArrowLeft /></Button>
          <div>
            <h1 className="font-display text-3xl font-semibold">{p.name}</h1>
            <p className="text-sm text-muted-foreground">{[p.gstin ? "GSTIN " + p.gstin : "Unregistered", p.phone, p.email, data.client.name].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" render={<a href={base + "?format=pdf" + q} target="_blank" rel="noreferrer" />}><FileDown />Export PDF</Button>
          <Button variant="outline" render={<a href={base + "?format=xlsx" + q} />}><FileSpreadsheet />Export Excel</Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label="Sales" value={inr(p.sales, 2)} icon={Receipt} />
        <StatCard label="Purchase" value={inr(p.purchases, 2)} icon={ShoppingCart} tone="info" />
        <StatCard label="Payment" value={inr(p.payments, 2)} icon={Wallet} tone="warning" />
        <StatCard label="Receipt" value={inr(p.receipts, 2)} icon={ArrowDownLeft} />
        <StatCard label={balanceLabel(data.closing) === "Settled" ? "Balance" : balanceLabel(data.closing)} value={inr(Math.abs(data.closing), 2)} hint={p.entries + " entries" + (p.lastDate ? " · last " + shortDate(p.lastDate) : "")} icon={ArrowUpRight} tone={data.closing < -0.004 ? "warning" : "primary"} />
      </div>
      <section className="overflow-hidden rounded-xl border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <div className="flex flex-wrap items-end gap-3">
            <h2 className="font-display text-xl font-semibold">Ledger</h2>
            <label className="grid gap-1 text-xs font-bold text-muted-foreground">From<input type="date" className="h-8 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
            <label className="grid gap-1 text-xs font-bold text-muted-foreground">To<input type="date" className="h-8 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
            {from || to ? <Button variant="ghost" size="sm" onClick={() => { setFrom(""); setTo(""); }}>Clear dates</Button> : null}
          </div>
          <div className="flex rounded-lg border bg-surface-low p-0.5 text-sm">
            {TABS.map(([key, label]) => (
              <button key={key || "all"} type="button" onClick={() => setKind(key)} className={"rounded-md px-3 py-1.5 font-bold " + (kind === key ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{label}</button>
            ))}
          </div>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-3 py-3">Type</th>
                <th className="px-3 py-3">Voucher / Invoice No.</th>
                <th className="px-3 py-3 text-right">Debit</th>
                <th className="px-3 py-3 text-right">Credit</th>
                <th className="px-3 py-3 text-right">GST</th>
                <th className="px-3 py-3 text-right">Balance</th>
                <th className="px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {from ? (
                <tr className="bg-surface-low/60">
                  <td className="num px-5 py-3 whitespace-nowrap">{shortDate(from)}</td>
                  <td className="px-3 py-3 font-bold" colSpan={5}>Opening balance</td>
                  <td className="num px-3 py-3 text-right font-mono text-[13px] font-bold">{inr(Math.abs(data.opening ?? 0), 2)} {(data.opening ?? 0) > 0.004 ? "Dr" : (data.opening ?? 0) < -0.004 ? "Cr" : ""}</td>
                  <td className="px-5 py-3" />
                </tr>
              ) : null}
              {data.rows.map((row) => (
                <tr key={row.id} className="hover:bg-surface-low">
                  <td className="num px-5 py-3 whitespace-nowrap">{shortDate(row.date)}</td>
                  <td className="px-3 py-3">{kindLabel(row.kind)}</td>
                  <td className="px-3 py-3 font-mono text-[13px]"><Link href={booksHref({ voucher: row.id })} className="text-primary hover:underline">{row.number || "Open"}</Link></td>
                  <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.debit ? inr(row.debit, 2) : "—"}</td>
                  <td className="num px-3 py-3 text-right font-mono text-[13px]">{row.credit ? inr(row.credit, 2) : "—"}</td>
                  <td className="num px-3 py-3 text-right font-mono text-[13px] text-muted-foreground">{row.gst ? inr(row.gst, 2) : "—"}</td>
                  <td className={"num px-3 py-3 text-right font-mono text-[13px] font-bold " + (row.balance < -0.004 ? "text-warning" : "")}>{inr(Math.abs(row.balance), 2)} {row.balance > 0.004 ? "Dr" : row.balance < -0.004 ? "Cr" : ""}</td>
                  <td className="px-5 py-3"><StatusBadge status={row.status} /></td>
                </tr>
              ))}
              {data.rows.length === 0 ? <tr><td colSpan={8} className="px-5 py-10 text-center text-muted-foreground">{from || to ? "No entries for this party in these dates." : "No entries for this party."}</td></tr> : null}
            </tbody>
          </table>
        </div>
        <p className={"border-t bg-surface-low px-5 py-3 text-sm " + balanceTone}>
          Closing balance: <span className="num font-bold">{inr(Math.abs(data.closing), 2)}</span> · {balanceLabel(data.closing)}
          <span className="ml-2 text-xs text-muted-foreground">Dr = party owes you, Cr = you owe the party</span>
        </p>
      </section>
    </Page>
  );
}
