"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { api } from "./api";

type Transaction = {
  id: string;
  postedOn: string;
  narration: string;
  debit: string;
  credit: string;
  balance: string;
  suggestedLedger: string;
  suggestionSource: "LEARNED" | "MOCK_AI";
  suggestionNote: string;
  ledger: string;
  voucherKind: "PAYMENT" | "RECEIPT" | "CONTRA";
  confidence: number;
  status: string;
  error: string | null;
};

type Snapshot = {
  clients: { id: string; name: string }[];
  statements: {
    id: string;
    filename: string;
    bank: string;
    scanned: boolean;
    source: string;
    bankLedger: string;
    transactions: Transaction[];
  }[];
};

export function StatementsScreen() {
  return (
    <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">Loading statements…</div>}>
      <StatementsBody />
    </Suspense>
  );
}

function StatementsBody() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientId = searchParams.get("client");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [bankLedger, setBankLedger] = useState("");
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    const path = clientId ? `/api/statements?clientId=${encodeURIComponent(clientId)}` : "/api/statements";
    const next = await api<Snapshot>(path);
    setSnapshot(next);
    setError(null);
    const ledger = next.statements[0]?.bankLedger;
    if (ledger) {
      setBankLedger((current) => current || ledger);
    }
  }, [clientId]);

  useEffect(() => {
    const run = () => {
      refresh().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load statements.");
      });
    };
    const kick = window.setTimeout(run, 0);
    const timer = window.setInterval(run, 4000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [refresh]);

  function choose(id: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("client", id);
    router.replace(`/statements?${params.toString()}`, { scroll: false });
    setBankLedger("");
    setSelected([]);
  }

  async function upload(file: File) {
    if (!clientId) {
      return;
    }
    const body = new FormData();
    body.set("clientId", clientId);
    body.set("file", file);
    setPending(true);
    try {
      const next = await api<Snapshot>("/api/statements/upload", { method: "POST", body });
      setSnapshot(next);
      toast.success("Statement read.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Upload failed.");
    } finally {
      setPending(false);
    }
  }

  async function saveRow(txn: Transaction, ledger: string, voucherKind: Transaction["voucherKind"]) {
    try {
      await api("/api/statements", {
        method: "POST",
        body: JSON.stringify({ action: "update", transactionId: txn.id, ledger, voucherKind }),
      });
      await refresh();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save the ledger.");
    }
  }

  async function push() {
    if (!clientId) {
      return;
    }
    setPending(true);
    try {
      const next = await api<Snapshot>("/api/statements", {
        method: "POST",
        body: JSON.stringify({ action: "push", clientId, transactionIds: selected, bankLedger }),
      });
      setSnapshot(next);
      setSelected([]);
      toast.success("Transactions queued for the Tally connector.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not queue the vouchers.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-5xl gap-4 px-4 py-6 md:px-8">
        <div>
          <h1 className="font-display text-3xl">Statements</h1>
          <p className="text-sm text-muted-foreground">
            Upload a PDF, Excel, or CSV, or pick up a statement a client already sent on WhatsApp. Mock AI suggests a ledger from the narration and from ledgers you have confirmed for this client.
          </p>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          {snapshot?.clients.map((client) => (
            <button
              key={client.id}
              type="button"
              onClick={() => choose(client.id)}
              className={`rounded-full px-3 py-1 text-sm ${client.id === clientId ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            >
              {client.name}
            </button>
          ))}
        </div>
        {clientId ? (
          <label className="flex w-fit cursor-pointer items-center rounded-lg border bg-card px-3 py-2 text-sm">
            {pending ? "Reading…" : "Upload statement"}
            <input
              type="file"
              accept=".pdf,.csv,.xls,.xlsx,application/pdf,text/csv"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void upload(file);
                }
                event.target.value = "";
              }}
            />
          </label>
        ) : (
          <p className="text-sm text-muted-foreground">Choose a client.</p>
        )}
        {snapshot?.statements.map((statement) => (
          <section key={statement.id} className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <h2 className="font-medium">{statement.filename}</h2>
                <p className="text-xs text-muted-foreground">
                  {statement.bank} · {statement.source === "WHATSAPP" ? "From WhatsApp" : "Uploaded"}
                  {statement.scanned ? " · scanned, read with mock OCR" : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  value={bankLedger}
                  onChange={(event) => setBankLedger(event.target.value)}
                  aria-label="Bank ledger in Tally"
                  className="w-48"
                />
                <Button disabled={pending || selected.length === 0} onClick={() => void push()}>
                  Post to Tally
                </Button>
              </div>
            </div>
            <table className="w-full text-left text-sm">
              <thead className="border-y text-xs tracking-wide text-muted-foreground uppercase">
                <tr>
                  <th className="px-3 py-2" />
                  <th className="px-3 py-2">Transaction</th>
                  <th className="px-3 py-2">Amount</th>
                  <th className="px-3 py-2">Ledger</th>
                </tr>
              </thead>
              <tbody>
                {statement.transactions.map((txn) => (
                  <tr key={txn.id} className="border-b align-top last:border-0">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${txn.narration}`}
                        disabled={txn.status === "PUSHED" || txn.status === "QUEUED"}
                        checked={selected.includes(txn.id)}
                        onChange={(event) => {
                          setSelected((current) => event.target.checked ? [...current, txn.id] : current.filter((id) => id !== txn.id));
                        }}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <p>{txn.postedOn}</p>
                      <p className="text-xs text-muted-foreground">{txn.narration}</p>
                      {txn.balance ? <p className="text-xs text-muted-foreground">Balance {txn.balance}</p> : null}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {txn.debit ? <p>Dr {txn.debit}</p> : null}
                      {txn.credit ? <p>Cr {txn.credit}</p> : null}
                    </td>
                    <td className="px-3 py-2">
                      <input
                        defaultValue={txn.ledger}
                        aria-label={`Ledger for ${txn.narration}`}
                        className="h-8 w-full rounded-lg border bg-background px-2 text-sm"
                        onBlur={(event) => {
                          if (event.target.value !== txn.ledger) {
                            void saveRow(txn, event.target.value, txn.voucherKind);
                          }
                        }}
                      />
                      <p className="mt-1 text-[11px] text-muted-foreground">{txn.suggestionNote}</p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge variant="outline">{txn.voucherKind}</Badge>
                        <Badge variant="secondary">{txn.suggestionSource === "LEARNED" ? "Learned" : "Mock AI"}</Badge>
                        <Badge variant="outline">{Math.round(txn.confidence * 100)}%</Badge>
                        <Badge variant={txn.status === "FAILED" ? "destructive" : "secondary"}>{txn.status}</Badge>
                      </div>
                      {txn.error ? <p className="mt-1 text-xs text-destructive">{txn.error}</p> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </div>
  );
}
