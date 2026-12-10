"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { api } from "./api";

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
  summary: { count: number; total: string; queued: number } | null;
  vouchers: Row[];
  masters: { ledgers: { name: string; parent: string }[]; groups: string[]; stock: { kind: string; name: string }[] };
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
    lines: { id: string; description: string; amount: string; hsn: string; quantity: string }[];
    client: { name: string };
  };
  logs: { id: string; status: string; message: string }[];
};

export function BooksScreen() {
  const router = useRouter();
  const voucherId = useSearchParams().get("voucher");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [clientId, setClientId] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = new URLSearchParams();
    if (clientId) query.set("clientId", clientId);
    if (kind) query.set("kind", kind);
    if (status) query.set("status", status);
    if (source) query.set("source", source);
    const timer = window.setTimeout(() => {
      api<Payload>(`/api/books?${query.toString()}`)
        .then(setData)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load books."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [clientId, kind, status, source]);

  useEffect(() => {
    if (!voucherId) {
      return;
    }
    const timer = window.setTimeout(() => {
      api<Detail>(`/api/books/${voucherId}`).then(setDetail).catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load the voucher.");
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [voucherId]);

  async function act(action: "retry" | "undo") {
    if (!voucherId) return;
    try {
      setDetail(await api<Detail>(`/api/books/${voucherId}`, { method: "POST", body: JSON.stringify({ action }) }));
      toast.success(action === "retry" ? "Retry queued." : "Undo queued.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Request failed.");
    }
  }

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  if (detail && voucherId) {
    const voucher = detail.voucher;
    return (
      <div className="mx-auto grid max-w-3xl gap-4 px-4 py-6">
        <button type="button" className="text-left text-sm underline" onClick={() => { setDetail(null); router.push("/books"); }}>Back to books</button>
        <h1 className="font-display text-3xl">{voucher.voucherNumber}</h1>
        <p className="text-sm text-muted-foreground">{voucher.client.name} · {voucher.voucherDate} · {voucher.kind} · {voucher.source} · {voucher.status}</p>
        <p className="text-sm">Party {voucher.partyLedger} · GSTIN {voucher.gstin || "—"} · Taxable {voucher.taxable || "—"} · CGST {voucher.cgst || "—"} · SGST {voucher.sgst || "—"} · IGST {voucher.igst || "—"} · Total ₹{voucher.amount}</p>
        {voucher.error ? <p className="text-sm text-destructive">{voucher.error}</p> : null}
        <ul className="text-sm">{voucher.lines.map((line) => <li key={line.id}>{line.description} {line.hsn ? `HSN ${line.hsn}` : ""} {line.quantity} · {line.amount}</li>)}</ul>
        <div className="flex gap-2">
          <Button onClick={() => void act("retry")}>Retry</Button>
          <Button variant="outline" onClick={() => void act("undo")}>Undo</Button>
        </div>
        <h2 className="font-medium">Sync log</h2>
        <ul className="text-sm">{detail.logs.map((log) => <li key={log.id}>{log.status}: {log.message}</li>)}{detail.logs.length === 0 ? <li>No sync events yet.</li> : null}</ul>
      </div>
    );
  }
  return (
    <div className="mx-auto grid max-w-6xl gap-4 px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Books</h1>
          <p className="text-sm text-muted-foreground">Vouchers mirrored from Tally, with the source and sync state.</p>
        </div>
        <div className="flex gap-2 text-sm">
          <a className="underline" href={`/api/books?format=csv${clientId ? `&clientId=${clientId}` : ""}`}>CSV</a>
          <a className="underline" href={`/api/books?format=xlsx${clientId ? `&clientId=${clientId}` : ""}`}>Excel</a>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Select value={clientId} onChange={setClientId} options={[["", "All clients"], ...(data?.clients ?? []).map((client) => [client.id, client.name] as [string, string])]} />
        <Select value={kind} onChange={setKind} options={[["", "All types"], ["SALES", "Sales"], ["PURCHASE", "Purchase"], ["PAYMENT", "Payment"], ["RECEIPT", "Receipt"], ["CONTRA", "Contra"]]} />
        <Select value={status} onChange={setStatus} options={[["", "All statuses"], ["DRAFT", "Draft"], ["QUEUED", "Queued"], ["PUSHED", "Pushed"], ["FAILED", "Failed"]]} />
        <Select value={source} onChange={setSource} options={[["", "All sources"], ["WHATSAPP", "WhatsApp"], ["EXCEL", "Excel"], ["BANK", "Bank"], ["PASTE", "Paste"], ["MANUAL", "Manual"]]} />
      </div>
      {data?.summary ? <p className="text-sm">{data.summary.count} vouchers · ₹{data.summary.total} · {data.summary.queued} waiting for Tally</p> : null}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs uppercase text-muted-foreground"><tr><th className="px-3 py-2">Voucher</th><th>Party</th><th>GST</th><th>Status</th></tr></thead>
          <tbody>
            {data?.vouchers.map((row) => (
              <tr key={row.id} className="border-b">
                <td className="px-3 py-2"><button type="button" className="font-medium underline" onClick={() => router.push(`/books?voucher=${row.id}`)}>{row.number}</button><p className="text-xs text-muted-foreground">{row.date} · {row.kind} · {row.source} · {row.clientName}</p></td>
                <td>{row.party}<p className="text-xs">₹{row.amount}</p></td>
                <td className="text-xs">{row.cgst ? `C ${row.cgst}` : ""} {row.sgst ? `S ${row.sgst}` : ""} {row.igst ? `I ${row.igst}` : ""}</td>
                <td><Badge variant={row.status === "FAILED" ? "destructive" : "secondary"}>{row.status}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section>
        <h2 className="font-medium">Masters</h2>
        <p className="text-xs text-muted-foreground">Groups: {data?.masters.groups.slice(0, 8).join(", ") || "none yet"}</p>
        <p className="text-xs text-muted-foreground">Ledgers: {data?.masters.ledgers.slice(0, 8).map((ledger) => ledger.name).join(", ") || "none yet"}</p>
        <p className="text-xs text-muted-foreground">Stock: {data?.masters.stock.map((item) => `${item.kind} ${item.name}`).join(", ") || "none yet"}</p>
      </section>
    </div>
  );
}

function Select({ value, onChange, options }: { value: string; onChange: (value: string) => void; options: [string, string][] }) {
  return (
    <select className="h-9 rounded-lg border bg-background px-2 text-sm" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([id, label]) => <option key={id || label} value={id}>{label}</option>)}
    </select>
  );
}
