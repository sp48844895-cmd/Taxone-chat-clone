"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { api } from "./api";

type Mapping = { field: string; header: string; source: "LEARNED" | "KEYWORD" | "MOCK_AI" };
type Row = {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  party: string;
  gstin: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  hsn: string;
  quantity: string;
  unit: string;
  confidence: number;
  status: string;
  error: string | null;
};
type RegisterFile = {
  id: string;
  filename: string;
  sheetName: string;
  headerRow: number;
  kind: string;
  status: string;
  source: string;
  mappings: Mapping[];
  rows: Row[];
};
type Snapshot = { clients: { id: string; name: string }[]; imports: RegisterFile[] };

const LABELS: Record<string, string> = {
  invoiceNo: "Invoice no",
  date: "Date",
  party: "Party",
  gstin: "GSTIN",
  taxable: "Taxable",
  cgst: "CGST",
  sgst: "SGST",
  igst: "IGST",
  total: "Total",
  hsn: "HSN",
};

export function RegistersScreen() {
  return (
    <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">Loading registers…</div>}>
      <RegistersBody />
    </Suspense>
  );
}

function RegistersBody() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientId = searchParams.get("client");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    const path = clientId ? `/api/registers?clientId=${encodeURIComponent(clientId)}` : "/api/registers";
    setSnapshot(await api<Snapshot>(path));
    setError(null);
  }, [clientId]);

  useEffect(() => {
    const run = () => {
      refresh().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load registers.");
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
    router.replace(`/registers?${params.toString()}`, { scroll: false });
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
      const next = await api<Snapshot>("/api/registers/upload", { method: "POST", body });
      setSnapshot(next);
      toast.success("Workbook read.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Upload failed.");
    } finally {
      setPending(false);
    }
  }

  async function push(importId: string) {
    setPending(true);
    try {
      await api("/api/registers", {
        method: "POST",
        body: JSON.stringify({ action: "push", importId, rowIds: selected }),
      });
      await refresh();
      setSelected([]);
      toast.success("Rows queued for the Tally connector.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not queue the rows.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-6xl gap-4 px-4 py-6 md:px-8">
        <div>
          <h1 className="font-display text-3xl">Registers</h1>
          <p className="text-sm text-muted-foreground">
            Sales, purchase, GST, and party workbooks. The header row and sheet are detected, columns are mapped, and you can correct a mapping before it is posted.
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
            {pending ? "Reading…" : "Upload workbook"}
            <input
              type="file"
              accept=".csv,.xls,.xlsx"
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
        ) : null}
        {snapshot?.imports.map((file) => (
          <section key={file.id} className="overflow-hidden rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <h2 className="font-medium">{file.filename}</h2>
                <p className="text-xs text-muted-foreground">
                  {file.status === "NEEDS_FILE"
                    ? "WhatsApp stored the file name only. Upload the workbook to extract it."
                    : `${file.kind} · sheet ${file.sheetName || "n/a"} · header row ${file.headerRow} · ${file.source === "WHATSAPP" ? "WhatsApp" : "Upload"}`}
                </p>
              </div>
              <Button disabled={pending || selected.length === 0 || file.status === "NEEDS_FILE"} onClick={() => void push(file.id)}>
                {file.kind === "PARTY" ? "Create ledgers" : "Post vouchers"}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 px-4 pb-3">
              {file.mappings.map((mapping) => (
                <Badge key={mapping.field} variant="outline">
                  {LABELS[mapping.field] ?? mapping.field} ← {mapping.header} · {mapping.source === "LEARNED" ? "remembered" : mapping.source === "MOCK_AI" ? "mock AI" : "keyword"}
                </Badge>
              ))}
            </div>
            {file.rows.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="border-y text-xs tracking-wide text-muted-foreground uppercase">
                    <tr>
                      <th className="px-2 py-2" />
                      <th className="px-2 py-2">Invoice</th>
                      <th className="px-2 py-2">Party</th>
                      <th className="px-2 py-2">GSTIN</th>
                      <th className="px-2 py-2">Taxable</th>
                      <th className="px-2 py-2">GST</th>
                      <th className="px-2 py-2">Total</th>
                      <th className="px-2 py-2">Confidence</th>
                      <th className="px-2 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {file.rows.map((row) => (
                      <tr key={row.id} className="border-b last:border-0">
                        <td className="px-2 py-2">
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.invoiceNo || row.party}`}
                            disabled={row.status === "PUSHED" || row.status === "QUEUED"}
                            checked={selected.includes(row.id)}
                            onChange={(event) => {
                              setSelected((current) => event.target.checked ? [...current, row.id] : current.filter((id) => id !== row.id));
                            }}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <p>{row.invoiceNo || "—"}</p>
                          <p className="text-xs text-muted-foreground">{row.invoiceDate}{row.hsn ? ` · HSN ${row.hsn}` : ""}{row.quantity ? ` · ${row.quantity} ${row.unit || "Nos"}` : ""}</p>
                        </td>
                        <td className="px-2 py-2">{row.party}</td>
                        <td className="px-2 py-2 font-mono text-xs">{row.gstin || "—"}</td>
                        <td className="px-2 py-2">{row.taxable || "—"}</td>
                        <td className="px-2 py-2 text-xs">
                          {row.cgst ? <p>C {row.cgst}</p> : null}
                          {row.sgst ? <p>S {row.sgst}</p> : null}
                          {row.igst ? <p>I {row.igst}</p> : null}
                        </td>
                        <td className="px-2 py-2">{row.total || "—"}</td>
                        <td className="px-2 py-2 text-xs">{Math.round(row.confidence * 100)}%</td>
                        <td className="px-2 py-2">
                          <Badge variant={row.status === "FAILED" ? "destructive" : "secondary"}>{row.status}</Badge>
                          {row.error ? <p className="mt-1 text-xs text-destructive">{row.error}</p> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  );
}
