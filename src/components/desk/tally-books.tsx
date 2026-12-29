"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { drCr, inrText, tallyDateText } from "@/lib/tally/books";

import { api } from "./api";

type Books = {
  companyName: string;
  sync: {
    lastPullAt: string | null;
    lastFullAt: string | null;
    lastAttemptAt: string | null;
    lastError: string | null;
    balanceDate: string;
    booksFrom: string;
    lastAlterId: number;
    counts: Record<string, number>;
  } | null;
  pending: { id: string; status: string; createdAt: string } | null;
  totals: { ledgers: number; vouchers: number; stockItems: number; receivable: number; payable: number } | null;
  ledgers: { id: string; name: string; parent: string; category: string; opening: number; closing: number; gstin: string; state: string }[];
  vouchers: { id: string; date: string; type: string; baseType: string; number: string; party: string; amount: number; origin: string; cancelled: boolean; narration: string; lines: number; items: number }[];
  stock: { id: string; name: string; parent: string; unit: string; closingQty: number; closingRate: number; closingValue: number }[];
};

type Tab = "ledgers" | "vouchers" | "stock";

function when(value: string | null | undefined): string {
  if (!value) return "never";
  return new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) + " IST";
}

export function TallyBooks({ clientId }: { clientId: string }) {
  const [books, setBooks] = useState<Books | null>(null);
  const [tab, setTab] = useState<Tab>("ledgers");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    const params = new URLSearchParams({ clientId });
    if (query.trim()) params.set("q", query.trim());
    setBooks(await api<Books>("/api/tally/books?" + params.toString()));
  }, [clientId, query]);

  useEffect(() => {
    const run = () => {
      refresh().catch(() => {});
    };
    const kick = window.setTimeout(run, 250);
    const timer = window.setInterval(run, 10000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function syncNow() {
    setPending(true);
    try {
      await api("/api/tally", { method: "POST", body: JSON.stringify({ action: "pull", clientId }) });
      toast.success("Sync queued. The connector on the Tally PC picks it up within a few seconds.");
      await refresh();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not queue the sync.");
    } finally {
      setPending(false);
    }
  }

  if (!books || !books.companyName) {
    return null;
  }
  const sync = books.sync;
  const totals = books.totals;
  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div>
          <h2 className="font-medium">Books from Tally · {books.companyName}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Last sync {when(sync?.lastPullAt)} · full check {when(sync?.lastFullAt)}
            {sync?.balanceDate ? " · balances as on " + tallyDateText(sync.balanceDate) : ""}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            The connector pulls every few minutes while it runs on the Tally PC. Vouchers read from Tally are only shown here; they are never sent back to Tally.
          </p>
          {sync?.lastError ? <p className="mt-1 text-xs text-destructive">Last pull failed: {sync.lastError}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {books.pending ? <Badge variant="secondary">{books.pending.status === "CLAIMED" ? "Syncing…" : "Queued"}</Badge> : null}
          <Button size="sm" disabled={pending || Boolean(books.pending)} onClick={() => void syncNow()}>
            Sync now
          </Button>
        </div>
      </div>
      {totals ? (
        <div className="grid grid-cols-2 gap-2 border-t px-4 py-3 text-sm md:grid-cols-5">
          <p><span className="block text-xs text-muted-foreground">Ledgers</span>{totals.ledgers}</p>
          <p><span className="block text-xs text-muted-foreground">Vouchers</span>{totals.vouchers}</p>
          <p><span className="block text-xs text-muted-foreground">Stock items</span>{totals.stockItems}</p>
          <p><span className="block text-xs text-muted-foreground">To receive</span>{inrText(totals.receivable)}</p>
          <p><span className="block text-xs text-muted-foreground">To pay</span>{inrText(totals.payable)}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
        {(["ledgers", "vouchers", "stock"] as const).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className={"rounded-full px-3 py-1 text-sm capitalize " + (tab === name ? "bg-primary text-primary-foreground" : "bg-muted")}
          >
            {name}
          </button>
        ))}
        <Input className="ml-auto h-8 max-w-56" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="max-h-[28rem] overflow-y-auto">
        {tab === "ledgers" ? (
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 border-y bg-card text-xs tracking-wide text-muted-foreground uppercase">
              <tr><th className="px-3 py-2">Ledger</th><th className="px-3 py-2">Group</th><th className="px-3 py-2 text-right">Opening</th><th className="px-3 py-2 text-right">Closing</th></tr>
            </thead>
            <tbody>
              {books.ledgers.map((ledger) => (
                <tr key={ledger.id} className="border-b last:border-0">
                  <td className="px-3 py-2"><p className="font-medium">{ledger.name}</p>{ledger.gstin ? <p className="text-xs text-muted-foreground">{ledger.gstin}{ledger.state ? " · " + ledger.state : ""}</p> : null}</td>
                  <td className="px-3 py-2 text-xs">{ledger.parent}{ledger.category && ledger.category !== ledger.parent ? <span className="text-muted-foreground"> · {ledger.category}</span> : null}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{drCr(ledger.opening)}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">{drCr(ledger.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {tab === "vouchers" ? (
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 border-y bg-card text-xs tracking-wide text-muted-foreground uppercase">
              <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Voucher</th><th className="px-3 py-2">Party</th><th className="px-3 py-2 text-right">Amount</th></tr>
            </thead>
            <tbody>
              {books.vouchers.map((voucher) => (
                <tr key={voucher.id} className="border-b last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap">{tallyDateText(voucher.date)}</td>
                  <td className="px-3 py-2">
                    <p className="font-medium">{voucher.type} {voucher.number}</p>
                    <p className="text-xs text-muted-foreground">
                      {voucher.lines} ledger lines{voucher.items ? " · " + voucher.items + " items" : ""}
                      {voucher.origin === "TAXONE" ? " · sent from Taxone" : ""}{voucher.cancelled ? " · cancelled" : ""}
                    </p>
                  </td>
                  <td className="px-3 py-2">{voucher.party || "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{inrText(voucher.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {tab === "stock" ? (
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 border-y bg-card text-xs tracking-wide text-muted-foreground uppercase">
              <tr><th className="px-3 py-2">Item</th><th className="px-3 py-2 text-right">Closing qty</th><th className="px-3 py-2 text-right">Rate</th><th className="px-3 py-2 text-right">Value</th></tr>
            </thead>
            <tbody>
              {books.stock.map((item) => (
                <tr key={item.id} className="border-b last:border-0">
                  <td className="px-3 py-2"><p className="font-medium">{item.name}</p>{item.parent ? <p className="text-xs text-muted-foreground">{item.parent}</p> : null}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{item.closingQty} {item.unit}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{item.closingRate ? inrText(item.closingRate) : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{inrText(item.closingValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {(tab === "ledgers" && books.ledgers.length === 0) || (tab === "vouchers" && books.vouchers.length === 0) || (tab === "stock" && books.stock.length === 0) ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">Nothing pulled yet. Start the connector on the Tally PC and press Sync now.</p>
        ) : null}
      </div>
    </section>
  );
}
