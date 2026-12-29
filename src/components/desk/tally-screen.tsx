"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Role } from "@/lib/types";
import { matchLedger, accountParent, partyParent } from "@/lib/tally/mapping";

import { api } from "./api";
import { TallyBooks } from "./tally-books";

const SAMPLE = `date,number,party,ledger,amount,type
2026-10-04,INV-104,Mehta Traders,Sales Accounts,11800,sales
2026-10-18,INV-118,Mehta Traders,Sales Accounts,5600,sales`;

type Snapshot = {
  clients: { id: string; name: string }[];
  companies: string[];
  link: { companyName: string } | null;
  ledgers: { name: string; parent: string }[];
  vouchers: {
    id: string;
    kind: "SALES" | "PURCHASE" | "PAYMENT" | "RECEIPT" | "CONTRA";
    voucherDate: string;
    voucherNumber: string;
    partyLedger: string;
    accountLedger: string;
    amount: string;
    status: string;
    error: string | null;
    tallyVoucherId: string | null;
    queue?: { state: "SENDING" | "WAITING" | "STOPPED" | "NO_JOB"; detail: string } | null;
  }[];
  jobs: { id: string; type: string; status: string; error: string | null }[];
  connector?: { tokens: number; lastSeenAt: string | null; online: boolean };
  audit: { id: string; kind: string; name: string; undoneAt: string | null; createdAt: string }[];
};

export function TallyScreen({ role }: { role: Role }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const clientId = searchParams.get("client");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [csv, setCsv] = useState(SAMPLE);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    const path = clientId ? `/api/tally?clientId=${encodeURIComponent(clientId)}` : "/api/tally";
    const next = await api<Snapshot>(path);
    setSnapshot(next);
    setError(null);
    if (next.link) {
      setCompanyName((current) => current || next.link?.companyName || "");
    }
  }, [clientId]);

  useEffect(() => {
    const run = () => {
      refresh().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load Tally.");
      });
    };
    const kick = window.setTimeout(run, 0);
    const timer = window.setInterval(run, 3000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [refresh]);

  function chooseClient(id: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("client", id);
    // Stay on whichever route is showing this screen (/app?m=tally or /tally).
    router.replace(`${window.location.pathname}?${params.toString()}`, { scroll: false });
  }

  async function post(body: unknown, success: string) {
    if (!clientId) {
      return;
    }
    setPending(true);
    try {
      const next = await api<Snapshot>("/api/tally", { method: "POST", body: JSON.stringify(body) });
      setSnapshot(next);
      toast.success(success);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Request failed.");
    } finally {
      setPending(false);
    }
  }

  const active = snapshot?.clients.find((client) => client.id === clientId) ?? null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-5xl gap-4 px-4 py-6 md:px-8">
        <div>
          <h1 className="font-display text-3xl">Tally</h1>
          <p className="text-sm text-muted-foreground">
            Extracted statements, bills, and registers post themselves when the client is set to automatic and the row is confident enough. The connector creates any missing company, ledger, tax ledger, stock item, unit, or voucher type, and every created master is listed here so it can be undone.
            {role === "STAFF" ? " You only see clients assigned to you." : ""}
          </p>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          {snapshot?.clients.map((client) => (
            <button
              key={client.id}
              type="button"
              onClick={() => chooseClient(client.id)}
              className={`rounded-full px-3 py-1 text-sm ${client.id === clientId ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            >
              {client.name}
            </button>
          ))}
        </div>
        {!active ? <p className="text-sm text-muted-foreground">Choose a client to map vouchers.</p> : null}
        {active && snapshot ? (
          <>
            <section className="rounded-xl border bg-card p-4">
              <h2 className="font-medium">Company for {active.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Ask the connector to list companies, then save the one that belongs to this client. Nothing from another client is included in the push.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => void post({ action: "enqueue", clientId: active.id, job: "LIST_COMPANIES" }, "Company list queued.")}
                >
                  Refresh companies
                </Button>
                <Button
                  variant="outline"
                  disabled={pending || !companyName}
                  onClick={() => void post({ action: "enqueue", clientId: active.id, job: "FETCH_LEDGERS" }, "Ledger fetch queued.")}
                >
                  Fetch ledgers
                </Button>
              </div>
              <label className="mt-3 grid gap-1 text-sm">
                Tally company
                <select
                  className="h-9 rounded-lg border bg-background px-2"
                  value={companyName}
                  onChange={(event) => setCompanyName(event.target.value)}
                >
                  <option value="">Select a company</option>
                  {snapshot.companies.map((company) => (
                    <option key={company} value={company}>{company}</option>
                  ))}
                  {companyName && !snapshot.companies.includes(companyName) ? (
                    <option value={companyName}>{companyName}</option>
                  ) : null}
                </select>
              </label>
              <Button
                className="mt-3"
                disabled={pending || !companyName}
                onClick={() => void post({ action: "link", clientId: active.id, companyName }, "Company linked.")}
              >
                Save link
              </Button>
              <p className="mt-3 text-xs text-muted-foreground">
                {snapshot.ledgers.length} ledgers cached
                {snapshot.link ? ` for ${snapshot.link.companyName}` : ""}. Latest job: {snapshot.jobs[0] ? `${snapshot.jobs[0].type} · ${snapshot.jobs[0].status}` : "none"}.
              </p>
            </section>
            {snapshot.link ? <TallyBooks clientId={active.id} /> : null}
            <section className="rounded-xl border bg-card p-4">
              <h2 className="font-medium">Rows from the workbook</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Paste sale or purchase rows exported from the Excel the client sent. Columns: date, number, party, ledger, amount, type.
              </p>
              <Textarea className="mt-3 min-h-28 font-mono text-xs" value={csv} onChange={(event) => setCsv(event.target.value)} />
              <Button
                className="mt-3"
                variant="outline"
                disabled={pending}
                onClick={() => void post({ action: "import", clientId: active.id, csv }, "Rows added for review.")}
              >
                Add rows for review
              </Button>
            </section>
            <ReviewTable
              snapshot={snapshot}
              selected={selected}
              setSelected={setSelected}
              pending={pending}
              onPush={() => void post({ action: "push", clientId: active.id, voucherIds: selected }, "Push queued. Missing ledgers are created in Tally first, then the vouchers.")}
            />
            <section className="rounded-xl border bg-card p-4">
              <h2 className="font-medium">What Tally created</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Each line is a master or voucher the connector added. Undo queues a delete for that one item. A retry of the same invoice or bank line does not create a second voucher.
              </p>
              {snapshot.audit.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nothing has been created for this client yet.</p> : null}
              <ul className="mt-3 divide-y">
                {snapshot.audit.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>
                      <span className="font-medium">{entry.kind}</span> {entry.name}
                      <span className="ml-2 text-xs text-muted-foreground">{new Date(entry.createdAt).toLocaleString()}</span>
                    </span>
                    {entry.undoneAt ? (
                      <Badge variant="outline">Undone</Badge>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => void post({ action: "undo", clientId: active.id, auditId: entry.id }, "Undo queued for the connector.")}
                      >
                        Undo
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}

type Snap = Snapshot;
type VoucherRow = Snapshot["vouchers"][number];

function canSelect(voucher: VoucherRow): boolean {
  return voucher.status !== "PUSHED";
}

function seenText(value: string | null | undefined): string {
  if (!value) return "never";
  return new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) + " IST";
}

function ReviewTable({
  snapshot,
  selected,
  setSelected,
  pending,
  onPush,
}: {
  snapshot: Snap;
  selected: string[];
  setSelected: (update: (current: string[]) => string[]) => void;
  pending: boolean;
  onPush: () => void;
}) {
  const selectableIds = snapshot.vouchers.filter(canSelect).map((voucher) => voucher.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.includes(id));
  const connector = snapshot.connector;
  const waiting = snapshot.vouchers.filter((voucher) => voucher.status === "QUEUED").length;
  const chosen = snapshot.vouchers.filter((voucher) => selected.includes(voucher.id));
  const missing = new Set<string>();
  for (const voucher of chosen.length ? chosen : snapshot.vouchers.filter(canSelect)) {
    const party = matchLedger(voucher.partyLedger, snapshot.ledgers, partyParent(voucher.kind));
    const account = matchLedger(voucher.accountLedger, snapshot.ledgers, accountParent(voucher.kind));
    if (party.create) missing.add(party.name);
    if (account.create) missing.add(account.name);
  }

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="font-medium">Review</h2>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={selectableIds.length === 0}
            onClick={() => setSelected(() => (allSelected ? [] : selectableIds))}
          >
            {allSelected ? "Clear selection" : "Select all"}
          </Button>
          <Button disabled={pending || selected.length === 0} onClick={onPush}>
            Push selected{selected.length ? " (" + selected.length + ")" : ""}
          </Button>
        </div>
      </div>
      <div className="grid gap-1 border-t px-4 py-3 text-sm">
        {!snapshot.link ? (
          <p className="text-amber-600 dark:text-amber-400">No Tally company is linked to this client yet. Choose the company above and press Save link. Until then the push uses a company with the client&apos;s name.</p>
        ) : null}
        {connector && connector.tokens === 0 ? (
          <p className="text-amber-600 dark:text-amber-400">No connector token yet. Open Settings → Tally connector, create a token, and start the connector on the Tally PC.</p>
        ) : connector && !connector.online ? (
          <p className="text-amber-600 dark:text-amber-400">
            The Tally connector is not running (last seen {seenText(connector.lastSeenAt)}). Rows you push wait here as QUEUED until it runs on the Tally PC with Tally open.
          </p>
        ) : connector ? (
          <p className="text-muted-foreground">Connector online, last seen {seenText(connector.lastSeenAt)}.</p>
        ) : null}
        {waiting > 0 ? (
          <p className="text-muted-foreground">{waiting} row{waiting === 1 ? " is" : "s are"} already QUEUED: saved from WhatsApp or pushed earlier and waiting for the connector. You can still select them and press Push selected to send them again.</p>
        ) : null}
        {missing.size > 0 ? (
          <p className="text-muted-foreground">{missing.size} ledger{missing.size === 1 ? "" : "s"} marked “Create” {missing.size === 1 ? "is" : "are"} not in Tally yet. Push selected creates them under the group shown, then sends the vouchers.</p>
        ) : null}
      </div>
      <table className="w-full text-left text-sm">
        <thead className="border-y text-xs tracking-wide text-muted-foreground uppercase">
          <tr>
            <th className="px-3 py-2">
              <input
                type="checkbox"
                aria-label="Select all vouchers"
                disabled={selectableIds.length === 0}
                checked={allSelected}
                onChange={() => setSelected(() => (allSelected ? [] : selectableIds))}
              />
            </th>
            <th className="px-3 py-2">Voucher</th>
            <th className="px-3 py-2">Ledgers</th>
            <th className="px-3 py-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.vouchers.map((voucher) => {
            const party = matchLedger(voucher.partyLedger, snapshot.ledgers, partyParent(voucher.kind));
            const account = matchLedger(voucher.accountLedger, snapshot.ledgers, accountParent(voucher.kind));
            const selectable = canSelect(voucher);
            return (
              <tr key={voucher.id} className="border-b last:border-0">
                <td className="px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${voucher.voucherNumber}`}
                    title={selectable ? undefined : "Already in Tally"}
                    disabled={!selectable}
                    checked={selected.includes(voucher.id)}
                    onChange={(event) => {
                      setSelected((current) => event.target.checked
                        ? [...current, voucher.id]
                        : current.filter((id) => id !== voucher.id));
                    }}
                  />
                </td>
                <td className="px-3 py-2">
                  <p className="font-medium">{voucher.voucherNumber}</p>
                  <p className="text-xs text-muted-foreground">{voucher.kind} · {voucher.voucherDate} · ₹{voucher.amount}</p>
                </td>
                <td className="px-3 py-2 text-xs">
                  <p>{party.name} {party.create ? <Badge variant="outline">Create {party.parent}</Badge> : null}</p>
                  <p className="mt-1">{account.name} {account.create ? <Badge variant="outline">Create {account.parent}</Badge> : null}</p>
                </td>
                <td className="px-3 py-2">
                  <Badge variant={voucher.status === "FAILED" ? "destructive" : "secondary"}>{voucher.status}</Badge>
                  {voucher.queue ? <p className="mt-1 text-xs text-muted-foreground">{voucher.queue.detail}</p> : null}
                  {voucher.tallyVoucherId ? <p className="mt-1 text-xs">Tally {voucher.tallyVoucherId}</p> : null}
                  {voucher.error ? <p className="mt-1 text-xs text-destructive">{voucher.error}</p> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {snapshot.vouchers.length === 0 ? <p className="px-4 py-6 text-sm text-muted-foreground">No voucher rows yet.</p> : null}
    </section>
  );
}
