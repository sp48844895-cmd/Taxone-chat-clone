"use client";

import { ArrowLeft, Download, FileDown, Printer, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { InvoiceModel } from "@/lib/invoice/model";

import { appHref, type AppModule } from "@/lib/app-route";

import { api } from "./api";
import { InvoiceView } from "./invoice-view";
import { DeskHeading, Page, StatusBadge, inr, kindLabel, shortDate } from "./ui-kit";

type Row = {
  id: string;
  clientName: string;
  kind: string;
  date: string;
  number: string;
  party: string;
  amount: string;
  source: string;
  status: string;
  cgst: string;
  sgst: string;
  igst: string;
};
type Payload = {
  clients: { id: string; name: string }[];
  summary: { count: number; total: string } | null;
  vouchers: Row[];
};

type Detail = {
  voucher: {
    voucherNumber: string;
    voucherDate: string;
    kind: string;
    source: string;
    status: string;
    partyLedger: string;
    amount: string;
    gstin: string;
    taxable: string;
    cgst: string;
    sgst: string;
    igst: string;
    error: string | null;
    reference?: string;
    ledgerEntries?: { ledger: string; side: "DR" | "CR"; amount: number; group?: string }[] | null;
    lines: { id: string; description: string; amount: string; hsn: string; quantity: string }[];
    client: { name: string };
  };
  logs: { id: string; status: string; message: string }[];
  invoice: InvoiceModel | null;
};

type BooksScreenProps = {
  /** Lock the list to one voucher kind (e.g. SALES on the Sales menu). */
  presetKind?: string;
  title?: string;
  subtitle?: string;
  listModule?: AppModule;
};

export function BooksScreen({
  presetKind,
  title = "All vouchers",
  subtitle = "Every sale, purchase, payment, and journal from WhatsApp and the desk — filter or open a row for detail.",
  listModule = "books",
}: BooksScreenProps = {}) {
  const router = useRouter();
  const voucherId = useSearchParams().get("voucher");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [clientId, setClientId] = useState("");
  const [kind, setKind] = useState(presetKind ?? "");
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = new URLSearchParams();
    if (clientId) query.set("clientId", clientId);
    if (kind) query.set("kind", kind);
    if (status) query.set("status", status);
    if (source) query.set("source", source);
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    const timer = window.setTimeout(() => {
      api<Payload>("/api/books?" + query.toString())
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load books."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [clientId, kind, status, source, from, to]);

  useEffect(() => {
    if (!voucherId) {
      return;
    }
    const timer = window.setTimeout(() => {
      api<Detail>("/api/books/" + voucherId).then(setDetail).catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load the voucher.");
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [voucherId]);

  async function remove() {
    if (!voucherId) return;
    if (!window.confirm("Delete this voucher? Its stock entries will be reversed. This cannot be undone.")) return;
    try {
      await api<{ deleted: boolean }>("/api/books/" + voucherId, { method: "POST", body: JSON.stringify({ action: "delete" }) });
      toast.success("Voucher deleted and stock reversed.");
      const removed = voucherId;
      setDetail(null);
      setData((current) => (current ? { ...current, vouchers: current.vouchers.filter((row) => row.id !== removed) } : current));
      router.push(listHref());
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Request failed.");
    }
  }

  function listHref(extra?: Record<string, string>) {
    return appHref(listModule, undefined, extra);
  }

  if (error) return <Page><p className="text-sm text-destructive">{error}</p></Page>;
  if (detail && voucherId) {
    const voucher = detail.voucher;
    return (
      <div className="mx-auto grid w-full max-w-5xl gap-5 px-4 py-6 md:px-6 print:block print:max-w-none print:p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <Button variant="outline" onClick={() => { setDetail(null); router.push(listHref()); }}><ArrowLeft />Back to list</Button>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => window.print()}><Printer />Print</Button>
            <Button variant="outline" render={<a href={"/api/books/" + voucherId + "/pdf"} target="_blank" rel="noreferrer" />}><FileDown />PDF</Button>
            <Button variant="outline" onClick={() => void remove()}><Trash2 />Delete</Button>
          </div>
        </div>
        {voucher.error ? <p className="rounded-lg bg-error-container px-3 py-2 text-sm text-on-error-container print:hidden">{voucher.error}</p> : null}
        {detail.invoice ? <InvoiceView invoice={detail.invoice} /> : null}
        {Array.isArray(voucher.ledgerEntries) && voucher.ledgerEntries.length > 0 ? (
          <section className="rounded-xl border bg-card print:hidden">
            <header className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="font-display text-xl font-semibold">Accounting Entry (Dr / Cr)</h2>
              {voucher.reference ? <span className="text-xs text-muted-foreground">Ref: {voucher.reference}</span> : null}
            </header>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
                  <tr><th className="px-5 py-2.5">Ledger</th><th className="px-3 py-2.5">Group</th><th className="px-3 py-2.5 text-right">Debit (Dr)</th><th className="px-5 py-2.5 text-right">Credit (Cr)</th></tr>
                </thead>
                <tbody className="divide-y">
                  {voucher.ledgerEntries.map((entry, idx) => (
                    <tr key={idx}>
                      <td className="px-5 py-2 font-medium">{entry.ledger}</td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">{entry.group || "—"}</td>
                      <td className="num px-3 py-2 text-right font-mono">{entry.side === "DR" ? inr(entry.amount, 2) : "—"}</td>
                      <td className="num px-5 py-2 text-right font-mono">{entry.side === "CR" ? inr(entry.amount, 2) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}
        <section className="rounded-xl border bg-card print:hidden">
          <header className="border-b px-5 py-3"><h2 className="font-display text-xl font-semibold">Activity log</h2></header>
          <ul className="divide-y text-sm">
            {detail.logs.map((log) => <li key={log.id} className="flex gap-3 px-5 py-2.5"><StatusBadge status={log.status} /><span>{log.message}</span></li>)}
            {detail.logs.length === 0 ? <li className="px-5 py-3 text-muted-foreground">No activity yet.</li> : null}
          </ul>
        </section>
      </div>
    );
  }
  const exportQuery = [clientId ? "&clientId=" + clientId : "", kind ? "&kind=" + kind : "", status ? "&status=" + status : "", source ? "&source=" + source : "", from ? "&from=" + from : "", to ? "&to=" + to : ""].join("");
  return (
    <Page wide>
      <DeskHeading title={title} subtitle={subtitle} />
      <section className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        {presetKind ? (
          <p className="text-sm font-medium text-muted-foreground">Showing: {kindLabel(presetKind)} only</p>
        ) : (
          <Field label="Voucher Type"><Select value={kind} onChange={setKind} options={[["", "All Types"], ["SALES", "Sales"], ["PURCHASE", "Purchase"], ["PAYMENT", "Payment"], ["RECEIPT", "Receipt"], ["CONTRA", "Contra"], ["CREDIT_NOTE", "Credit Note"], ["DEBIT_NOTE", "Debit Note"], ["JOURNAL", "Journal"]]} /></Field>
        )}
        {(data?.clients.length ?? 0) > 1 ? <Field label="Client"><Select value={clientId} onChange={setClientId} options={[["", "All clients"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} /></Field> : null}
        <Field label="Status"><Select value={status} onChange={setStatus} options={[["", "All statuses"], ["DRAFT", "Draft"], ["PUSHED", "Saved"], ["FAILED", "Failed"], ["CANCELLED", "Cancelled"]]} /></Field>
        <Field label="Source"><Select value={source} onChange={setSource} options={[["", "All sources"], ["WHATSAPP", "WhatsApp"], ["EXCEL", "Excel"], ["BANK", "Bank"], ["PASTE", "Chat entry"], ["MANUAL", "Manual"]]} /></Field>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
        <div className="ml-auto flex gap-2">
          <Button variant="outline" render={<a href={"/api/books?format=csv" + exportQuery} />}><Download />CSV</Button>
          <Button render={<a href={"/api/books?format=xlsx" + exportQuery} />}><Download />Export Excel</Button>
        </div>
      </section>
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-surface-low text-xs font-bold text-muted-foreground">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-3 py-3">Type</th>
                <th className="px-3 py-3">Party</th>
                <th className="px-3 py-3">Invoice No.</th>
                <th className="px-3 py-3 text-right">Amount</th>
                <th className="px-3 py-3 text-right">GST</th>
                <th className="px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data?.vouchers.map((row) => {
                const tax = (Number(row.cgst) || 0) + (Number(row.sgst) || 0) + (Number(row.igst) || 0);
                return (
                  <tr key={row.id} className="cursor-pointer hover:bg-surface-low" onClick={() => router.push(listHref({ voucher: row.id }))}>
                    <td className="num px-5 py-3 whitespace-nowrap">{shortDate(row.date)}</td>
                    <td className="px-3 py-3">{kindLabel(row.kind)}</td>
                    <td className="px-3 py-3 font-bold">{row.party}{(data?.clients.length ?? 0) > 1 ? <span className="block text-xs font-normal text-muted-foreground">{row.clientName}</span> : null}</td>
                    <td className="px-3 py-3 font-mono text-[13px]">{row.number || "—"}</td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px]">{inr(row.amount, 2)}</td>
                    <td className="num px-3 py-3 text-right font-mono text-[13px] text-muted-foreground">{tax ? inr(tax, 2) : "—"}</td>
                    <td className="px-5 py-3"><StatusBadge status={row.status} /></td>
                  </tr>
                );
              })}
              {data && data.vouchers.length === 0 ? <tr><td colSpan={7} className="px-5 py-10 text-center text-muted-foreground">No vouchers yet.</td></tr> : null}
              {!data ? <tr><td colSpan={7} className="px-5 py-10 text-center text-muted-foreground">Loading…</td></tr> : null}
            </tbody>
          </table>
        </div>
        {data?.summary ? (
          <p className="border-t bg-surface-low px-5 py-3 text-xs text-muted-foreground">
            Showing {data.summary.count} vouchers · Total <span className="num font-bold text-foreground">{inr(data.summary.total, 2)}</span>
          </p>
        ) : null}
      </section>
    </Page>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid gap-1 text-xs font-bold text-muted-foreground">{label}{children}</label>;
}

/** From / To dates; one day is the same date in both, "1-15" is the 1st and the 15th. */
function DateRange({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (value: string) => void; onTo: (value: string) => void }) {
  const input = "h-9 rounded-lg border bg-card px-2 text-sm font-normal text-foreground";
  return (
    <>
      <Field label="From"><input type="date" className={input} value={from} max={to || undefined} onChange={(event) => onFrom(event.target.value)} /></Field>
      <Field label="To"><input type="date" className={input} value={to} min={from || undefined} onChange={(event) => onTo(event.target.value)} /></Field>
      {from || to ? <Button variant="ghost" className="self-end" onClick={() => { onFrom(""); onTo(""); }}>Clear dates</Button> : null}
    </>
  );
}

function Select({ value, onChange, options }: { value: string; onChange: (value: string) => void; options: [string, string][] }) {
  return (
    <select className="h-9 min-w-36 rounded-lg border bg-card px-2 text-sm font-normal text-foreground" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([id, label]) => <option key={id || label} value={id}>{label}</option>)}
    </select>
  );
}
