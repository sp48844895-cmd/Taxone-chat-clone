"use client";

import "@/styles/clients-screen.css";

import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  MoreHorizontal,
  Search,
  ShoppingBag,
  UserRound,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { appHref } from "@/lib/app-route";
import { partyKindLabel, type BalanceStatus, type PartyKind } from "@/lib/desk/party-kind";
import { formatListTime } from "@/lib/format";
import type { ClientView, UnifiedPartyRow } from "@/lib/types";

import { api } from "./api";
import { ClientDialog } from "./client-dialog";
import { ClientProfileScreen } from "./client-profile-screen";
import { PartyEditDialog } from "./party-edit-dialog";
import { Page, inr, shortDate } from "./ui-kit";

const PAGE_SIZE = 25;

type GstinFilter = "ALL" | "registered" | "missing";
type LastTxnFilter = "ALL" | "7d" | "30d" | "90d" | "older" | "none";

function hasGstin(row: UnifiedPartyRow) {
  const g = (row.gstin || "").trim().toUpperCase();
  return g.length > 0 && g !== "UNREGISTERED";
}

function activityMs(value: string | null): number | null {
  if (!value) return null;
  const iso = value.length === 10 ? `${value}T12:00:00.000Z` : value;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function matchesLastTxn(row: UnifiedPartyRow, filter: LastTxnFilter): boolean {
  if (filter === "ALL") return true;
  const ms = activityMs(row.lastActivityAt);
  if (ms == null) return filter === "none";
  if (filter === "none") return false;
  const ageDays = (Date.now() - ms) / 86_400_000;
  if (filter === "7d") return ageDays <= 7;
  if (filter === "30d") return ageDays <= 30;
  if (filter === "90d") return ageDays <= 90;
  return ageDays > 90;
}

function formatLast(row: UnifiedPartyRow): string {
  if (!row.lastActivityAt) return "No activity yet";
  if (row.lastActivityAt.length === 10) return shortDate(row.lastActivityAt);
  return formatListTime(row.lastActivityAt) || shortDate(row.lastActivityAt.slice(0, 10));
}

function moneyCell(amount: number) {
  if (amount <= 0.004) return <span className="clients-gstin--missing"> </span>;
  return inr(amount, 2);
}

function KindBadge({ kind }: { kind: PartyKind }) {
  const label = partyKindLabel(kind);
  const mod =
    kind === "CUSTOMER" ? "customer" : kind === "SUPPLIER" ? "supplier" : kind === "BOTH" ? "both" : "contact";
  return <span className={`clients-kind-badge clients-kind-badge--${mod}`}>{label}</span>;
}

function BalanceBadge({ row }: { row: UnifiedPartyRow }) {
  if (row.balanceStatus === "settled") {
    return (
      <div className="clients-balance-badge clients-balance-badge--settled">
        <span className="clients-balance-badge__tag">Settled</span>
      </div>
    );
  }
  const mod = row.balanceStatus === "receivable" ? "receivable" : "payable";
  const tag = row.balanceStatus === "receivable" ? "Receivable" : "Payable";
  return (
    <div className={`clients-balance-badge clients-balance-badge--${mod}`}>
      <span className="clients-balance-badge__amount">{inr(Math.abs(row.net), 2)}</span>
      <span className="clients-balance-badge__tag">{tag}</span>
    </div>
  );
}

function PartySubline({ row }: { row: UnifiedPartyRow }) {
  const parts: string[] = [];
  if (row.phoneDisplay) parts.push(row.phoneDisplay);
  if (row.bookName !== row.name) parts.push(`Desk · ${row.bookName}`);
  return (
    <motionPartySub row={row} parts={parts} />
  );
}

function motionPartySub({ row, parts }: { row: UnifiedPartyRow; parts: string[] }) {
  return (
    <div className="clients-party-sub">
      {parts.length > 0 ? <span>{parts.join(" · ")}</span> : null}
      {row.isWhatsAppContact ? <span className="clients-badge-wa">WhatsApp</span> : null}
      {row.unreadCount > 0 ? (
        <span className="clients-badge-wa" style={{ borderColor: "rgba(134,239,172,0.4)", color: "#86efac" }}>
          {row.unreadCount} new
        </span>
      ) : null}
    </div>
  );
}

function RowActions({
  row,
  onView,
  onEdit,
  onDelete,
}: {
  row: UnifiedPartyRow;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const ledger = row.partyKind !== "CONTACT" || row.voucherEntries > 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" className="size-8 rounded-lg" aria-label={`Actions for ${row.name}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-[10rem]">
        <DropdownMenuItem onClick={onView}>View profile</DropdownMenuItem>
        {ledger ? <DropdownMenuItem onClick={onView}>View ledger</DropdownMenuItem> : null}
        <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ClientsScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const profileView = searchParams.get("v") === "profile";
  const profileClientId = searchParams.get("clientId") ?? "";
  const profileLedgerId = searchParams.get("ledgerId") ?? "";

  const [rows, setRows] = useState<UnifiedPartyRow[]>([]);
  const [query, setQuery] = useState("");
  const [partyKind, setPartyKind] = useState<PartyKind | "ALL">("ALL");
  const [balanceStatus, setBalanceStatus] = useState<BalanceStatus | "ALL">("ALL");
  const [gstinFilter, setGstinFilter] = useState<GstinFilter>("ALL");
  const [lastTxnFilter, setLastTxnFilter] = useState<LastTxnFilter>("ALL");
  const [page, setPage] = useState(1);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingDesk, setEditingDesk] = useState<ClientView | null>(null);
  const [editingParty, setEditingParty] = useState<UnifiedPartyRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<UnifiedPartyRow | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [deskById, setDeskById] = useState<Map<string, ClientView>>(new Map());

  const filtersActive =
    partyKind !== "ALL" || balanceStatus !== "ALL" || gstinFilter !== "ALL" || lastTxnFilter !== "ALL" || query.trim().length > 0;

  async function load() {
    const [registry, clientsPayload] = await Promise.all([
      api<{ rows: UnifiedPartyRow[] }>("/api/clients/registry"),
      api<{ clients: ClientView[] }>("/api/clients"),
    ]);
    setRows(registry.rows);
    setDeskById(new Map(clientsPayload.clients.map((client) => [client.id, client])));
    setError(null);
    setReady(true);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      load().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load clients.");
        setReady(true);
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (partyKind !== "ALL" && row.partyKind !== partyKind) return false;
      if (balanceStatus !== "ALL" && row.balanceStatus !== balanceStatus) return false;
      if (gstinFilter === "registered" && !hasGstin(row)) return false;
      if (gstinFilter === "missing" && hasGstin(row)) return false;
      if (!matchesLastTxn(row, lastTxnFilter)) return false;
      if (!needle) return true;
      const hay = `${row.name} ${row.phone} ${row.phoneDisplay} ${row.gstin} ${row.bookName}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [rows, query, partyKind, balanceStatus, gstinFilter, lastTxnFilter]);

  const summary = useMemo(() => {
    let customers = 0;
    let suppliers = 0;
    let receivable = 0;
    let payable = 0;
    for (const row of rows) {
      if (row.partyKind === "CUSTOMER" || row.partyKind === "BOTH") customers += 1;
      if (row.partyKind === "SUPPLIER" || row.partyKind === "BOTH") suppliers += 1;
      if (row.balanceStatus === "receivable") receivable += row.net;
      if (row.balanceStatus === "payable") payable += Math.abs(row.net);
    }
    return { total: rows.length, customers, suppliers, receivable, payable };
  }, [rows]);

  useEffect(() => {
    setPage(1);
  }, [query, partyKind, balanceStatus, gstinFilter, lastTxnFilter]);

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageRows = visible.slice(pageStart, pageStart + PAGE_SIZE);

  function clearFilters() {
    setQuery("");
    setPartyKind("ALL");
    setBalanceStatus("ALL");
    setGstinFilter("ALL");
    setLastTxnFilter("ALL");
    setPage(1);
  }

  function openProfile(row: UnifiedPartyRow) {
    router.push(appHref("clients", "profile", { clientId: row.clientId, ledgerId: row.ledgerId }));
  }

  function closeProfile() {
    router.push(appHref("clients"));
  }

  function editRow(row: UnifiedPartyRow) {
    if (row.isWhatsAppContact && !row.partyId) {
      const desk = deskById.get(row.clientId);
      if (desk) setEditingDesk(desk);
      return;
    }
    if (row.partyId) {
      setEditingParty(row);
      return;
    }
    toast.message("This party exists only on vouchers. Save a new party with the same name from WhatsApp or books to edit details.");
  }

  async function confirmDelete() {
    if (!removing) return;
    setPendingDelete(true);
    try {
      if (removing.isWhatsAppContact && !removing.partyId) {
        await api(`/api/clients/${removing.clientId}`, { method: "DELETE" });
        toast.success("WhatsApp desk contact removed.");
      } else if (removing.partyId) {
        await api(`/api/parties/${removing.partyId}`, { method: "DELETE" });
        toast.success("Party master removed. Vouchers are unchanged.");
      } else {
        toast.error("Cannot delete a voucher-only party from here.");
        setRemoving(null);
        return;
      }
      setRows((current) => current.filter((row) => row.rowKey !== removing.rowKey));
      setRemoving(null);
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not remove.");
    } finally {
      setPendingDelete(false);
    }
  }

  if (profileView && profileClientId && profileLedgerId) {
    return <ClientProfileScreen clientId={profileClientId} ledgerId={profileLedgerId} onBack={closeProfile} />;
  }

  return (
    <Page wide className="clients-parties">
      <header className="clients-parties__header">
        <div>
          <h1 className="clients-parties__title">Clients &amp; Parties</h1>
          <p className="clients-parties__meta">
            <strong>{summary.total}</strong> parties · WhatsApp desks, customers, and suppliers in one place
          </p>
        </div>
        <Button size="lg" className="rounded-[10px] px-5 shadow-md" onClick={() => setCreating(true)}>
          Add client
        </Button>
      </header>

      <section className="clients-summary-grid" aria-label="Summary">
        <SummaryCard label="Total parties" value={String(summary.total)} />
        <SummaryCard label="Customers" value={String(summary.customers)} />
        <SummaryCard label="Suppliers" value={String(summary.suppliers)} />
        <SummaryCard label="Total receivable" value={inr(summary.receivable, 2)} tone="receivable" />
        <SummaryCard label="Total payable" value={inr(summary.payable, 2)} tone="payable" />
      </section>

      <section className="clients-toolbar" aria-label="Search and filters">
        <div className="clients-search">
          <Search aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by party name, phone, GSTIN, or desk"
            aria-label="Search parties"
          />
        </div>
        <div className="clients-filters">
          <FilterChip id="f-type" label="Party type" value={partyKind} onChange={(v) => setPartyKind(v as PartyKind | "ALL")}>
            <SelectItem value="ALL">All types</SelectItem>
            <SelectItem value="CUSTOMER">Customer</SelectItem>
            <SelectItem value="SUPPLIER">Supplier</SelectItem>
            <SelectItem value="BOTH">Both</SelectItem>
            <SelectItem value="CONTACT">Contact</SelectItem>
          </FilterChip>
          <FilterChip id="f-balance" label="Balance" value={balanceStatus} onChange={(v) => setBalanceStatus(v as BalanceStatus | "ALL")}>
            <SelectItem value="ALL">All balances</SelectItem>
            <SelectItem value="receivable">Receivable</SelectItem>
            <SelectItem value="payable">Payable</SelectItem>
            <SelectItem value="settled">Settled</SelectItem>
          </FilterChip>
          <FilterChip id="f-gstin" label="GSTIN" value={gstinFilter} onChange={(v) => setGstinFilter(v as GstinFilter)}>
            <SelectItem value="ALL">Any GSTIN</SelectItem>
            <SelectItem value="registered">Registered</SelectItem>
            <SelectItem value="missing">Not on file</SelectItem>
          </FilterChip>
          <FilterChip id="f-last" label="Last activity" value={lastTxnFilter} onChange={(v) => setLastTxnFilter(v as LastTxnFilter)}>
            <SelectItem value="ALL">Any time</SelectItem>
            <SelectItem value="7d">Last 7 days</SelectItem>
            <SelectItem value="30d">Last 30 days</SelectItem>
            <SelectItem value="90d">Last 90 days</SelectItem>
            <SelectItem value="older">Older than 90 days</SelectItem>
            <SelectItem value="none">No activity</SelectItem>
          </FilterChip>
          {filtersActive ? (
            <Button variant="ghost" size="sm" className="mb-0.5 h-9 rounded-lg" onClick={clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
      </section>

      {!ready ? (
        <div className="clients-loading" role="status">
          <Loader2 className="mx-auto mb-2 size-6 animate-spin opacity-70" />
          Loading parties…
        </div>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {ready && !error && visible.length === 0 ? (
        <div className="clients-empty">
          <Users className="mx-auto mb-3 size-8 opacity-40" />
          <p className="text-sm font-medium text-foreground">
            {rows.length === 0 ? "No parties yet" : "No matches for these filters"}
          </p>
          <p className="mt-1 text-xs">
            {rows.length === 0
              ? "Add a WhatsApp desk client or record a sale or purchase to see parties here."
              : "Try clearing filters or broadening your search."}
          </p>
          {filtersActive ? (
            <Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : null}

      {ready && visible.length > 0 ? (
        <div className="clients-table-panel">
          <div className="clients-table-desktop clients-table-wrap">
            <table className="clients-table">
              <thead>
                <tr>
                  <th>Party name</th>
                  <th className="hidden lg:table-cell">Contact / GSTIN</th>
                  <th>Type</th>
                  <th className="col-money hidden md:table-cell">Sales</th>
                  <th className="col-money hidden md:table-cell">Purchase</th>
                  <th className="col-money">Outstanding</th>
                  <th className="hidden sm:table-cell">Last transaction</th>
                  <th className="col-actions"> </th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.rowKey}>
                    <td>
                      <p className="clients-party-name">{row.name}</p>
                      <PartySubline row={row} />
                      <p className="clients-gstin mt-1 lg:hidden">
                        {hasGstin(row) ? row.gstin : <span className="clients-gstin--missing">GSTIN not on file</span>}
                      </p>
                    </td>
                    <td className="hidden lg:table-cell">
                      {row.phoneDisplay ? <p className="text-xs text-muted-foreground">{row.phoneDisplay}</p> : null}
                      {hasGstin(row) ? <p className="clients-gstin mt-0.5">{row.gstin}</p> : (
                        <p className="clients-gstin--missing">GSTIN not on file</p>
                      )}
                    </td>
                    <td>
                      <KindBadge kind={row.partyKind} />
                    </td>
                    <td className="col-money hidden md:table-cell">{moneyCell(row.sales)}</td>
                    <td className="col-money hidden md:table-cell">{moneyCell(row.purchases)}</td>
                    <td className="col-money">
                      <BalanceBadge row={row} />
                    </td>
                    <td className="hidden sm:table-cell">
                      <span className="clients-muted-last">{formatLast(row)}</span>
                    </td>
                    <td className="col-actions">
                      <RowActions row={row} onView={() => openProfile(row)} onEdit={() => editRow(row)} onDelete={() => setRemoving(row)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="clients-party-cards">
            {pageRows.map((row) => (
              <article key={row.rowKey} className="clients-party-card">
                <div className="clients-party-card__head">
                  <div>
                    <p className="clients-party-name">{row.name}</p>
                    <PartySubline row={row} />
                  </div>
                  <RowActions row={row} onView={() => openProfile(row)} onEdit={() => editRow(row)} onDelete={() => setRemoving(row)} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <KindBadge kind={row.partyKind} />
                  <BalanceBadge row={row} />
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">Sales</dt>
                    <dd className="font-mono">{row.sales > 0.004 ? inr(row.sales, 2) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Purchase</dt>
                    <dd className="font-mono">{row.purchases > 0.004 ? inr(row.purchases, 2) : "—"}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">Last transaction</dt>
                    <dd>{formatLast(row)}</dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>

          <footer className="clients-table-footer">
            <span>
              Showing {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, visible.length)} of {visible.length} parties
              {filtersActive ? ` (filtered from ${rows.length})` : ""}
            </span>
            <div className="clients-pagination">
              <Button variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </Button>
              <span className="px-2 tabular-nums">
                {safePage} / {totalPages}
              </span>
              <Button variant="outline" size="sm" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                Next
              </Button>
            </div>
          </footer>
        </div>
      ) : null}

      <ClientDialog
        open={creating || Boolean(editingDesk)}
        onOpenChange={(open) => {
          if (!open) {
            setCreating(false);
            setEditingDesk(null);
          }
        }}
        client={editingDesk}
        onSaved={() => void load()}
      />
      <PartyEditDialog open={Boolean(editingParty)} onOpenChange={(open) => !open && setEditingParty(null)} row={editingParty} onSaved={() => void load()} />
      <Dialog open={Boolean(removing)} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>
              {removing?.partyId
                ? "Removes the party master record. Saved vouchers stay in books."
                : "Removes the WhatsApp desk contact and thread. This does not message them on WhatsApp."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={pendingDelete}>
              Keep
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()} disabled={pendingDelete}>
              {pendingDelete ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function SummaryCard({ label, value, tone }: { label: string; value: string; tone?: "receivable" | "payable" }) {
  return (
    <podium className={`clients-summary-card ${tone ? `clients-summary-card--${tone}` : ""}`}>
      <p className="clients-summary-card__label">{label}</p>
      <p className={`clients-summary-card__value ${tone ? "clients-summary-card__value--money" : ""}`}>{value}</p>
    </podium>
  );
}

function FilterChip({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="clients-filter-chip">
      <label htmlFor={id}>{label}</label>
      <Select value={value} onValueChange={(next) => next && onChange(next)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
    </div>
  );
}