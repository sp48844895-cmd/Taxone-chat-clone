"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatListTime } from "@/lib/format";
import type { ClientView } from "@/lib/types";

import { api } from "./api";
import { ClientDialog } from "./client-dialog";

export function ClientsScreen() {
  const [clients, setClients] = useState<ClientView[]>([]);
  const [query, setQuery] = useState("");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ClientView | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<ClientView | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);

  async function load() {
    const payload = await api<{ clients: ClientView[] }>("/api/clients");
    setClients(payload.clients);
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
    if (!needle) {
      return clients;
    }
    return clients.filter((client) =>
      `${client.name} ${client.phone} ${client.gstin ?? ""}`.toLowerCase().includes(needle),
    );
  }, [clients, query]);

  async function confirmDelete() {
    if (!removing) {
      return;
    }
    setPendingDelete(true);
    try {
      await api(`/api/clients/${removing.id}`, { method: "DELETE" });
      setClients((current) => current.filter((client) => client.id !== removing.id));
      toast.success("Client removed.");
      setRemoving(null);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not remove the client.");
    } finally {
      setPendingDelete(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-6 md:px-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl">Clients</h1>
            <p className="text-sm text-muted-foreground">The people and firms this workspace talks to on WhatsApp.</p>
          </div>
          <Button onClick={() => setCreating(true)}>Add client</Button>
        </div>
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, phone, or GSTIN" aria-label="Search clients" />
        {!ready ? <p className="text-sm text-muted-foreground">Loading clients…</p> : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {ready && !error && visible.length === 0 ? (
          <div className="rounded-xl border bg-card px-4 py-8 text-sm text-muted-foreground">
            {clients.length === 0 ? "No clients yet. Add the first one to start a thread." : "No clients match that search."}
          </div>
        ) : null}
        <div className="overflow-hidden rounded-xl border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-xs tracking-wide text-muted-foreground uppercase">
              <tr>
                <th className="px-4 py-3 font-medium">Client</th>
                <th className="hidden px-4 py-3 font-medium md:table-cell">GSTIN</th>
                <th className="hidden px-4 py-3 font-medium sm:table-cell">Last</th>
                <th className="px-4 py-3 font-medium"> </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((client) => (
                <tr key={client.id} className="border-b last:border-0">
                  <td className="px-4 py-3">
                    <p className="font-medium">{client.name}</p>
                    <p className="text-xs text-muted-foreground">{client.phoneDisplay}</p>
                    <p className="font-mono text-[11px] text-muted-foreground md:hidden">{client.gstin ?? "No GSTIN"}</p>
                  </td>
                  <td className="hidden px-4 py-3 font-mono text-xs md:table-cell">{client.gstin ?? "—"}</td>
                  <td className="hidden px-4 py-3 text-xs text-muted-foreground sm:table-cell">
                    {formatListTime(client.lastMessageAt) || "—"}
                    {client.unreadCount > 0 ? (
                      <Badge className="ml-2" variant="secondary">
                        {client.unreadCount} new
                      </Badge>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex justify-end gap-2">
                      <Link href={`/inbox?c=${client.id}`} className="text-xs text-primary underline-offset-4 hover:underline">
                        Open
                      </Link>
                      <button type="button" className="text-xs text-foreground underline-offset-4 hover:underline" onClick={() => setEditing(client)}>
                        Edit
                      </button>
                      <button type="button" className="text-xs text-destructive underline-offset-4 hover:underline" onClick={() => setRemoving(client)}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ClientDialog
        open={creating || Boolean(editing)}
        onOpenChange={(open) => {
          if (!open) {
            setCreating(false);
            setEditing(null);
          }
        }}
        client={editing}
        onSaved={(client) => {
          setClients((current) => {
            const exists = current.some((item) => item.id === client.id);
            if (!exists) {
              return [client, ...current];
            }
            return current.map((item) => (item.id === client.id ? client : item));
          });
        }}
      />
      <Dialog open={Boolean(removing)} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>The thread is deleted with the client. This does not message them on WhatsApp.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={pendingDelete}>
              Keep
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()} disabled={pendingDelete}>
              {pendingDelete ? "Removing…" : "Remove client"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
