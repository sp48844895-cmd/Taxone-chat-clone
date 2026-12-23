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
import { DeskHeading, Page } from "./ui-kit";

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
    <Page>
      <DeskHeading
        title="Clients"
        subtitle="The people and firms this workspace talks to on WhatsApp."
        action={<Button onClick={() => setCreating(true)}>Add client</Button>}
      />
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, phone, or GSTIN" aria-label="Search clients" className="form-input" />
        {!ready ? <p className="text-sm text-muted-foreground">Loading clients…</p> : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {ready && !error && visible.length === 0 ? (
        <div className="glass-panel px-4 py-8 text-sm text-muted-foreground">
          {clients.length === 0 ? "No clients yet. Add the first one to start a thread." : "No clients match that search."}
        </div>
      ) : null}
      <div className="glass-panel overflow-hidden">
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Client</th>
                <th className="hidden md:table-cell">GSTIN</th>
                <th className="hidden sm:table-cell">Last</th>
                <th> </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((client) => (
                <tr key={client.id}>
                  <td>
                    <p className="font-medium">{client.name}</p>
                    <p className="text-xs text-muted-foreground">{client.phoneDisplay}</p>
                    <p className="font-mono text-[11px] text-muted-foreground md:hidden">{client.gstin ?? "No GSTIN"}</p>
                  </td>
                  <td className="hidden font-mono text-xs md:table-cell">{client.gstin ?? "—"}</td>
                  <td className="hidden text-xs text-muted-foreground sm:table-cell">
                    {formatListTime(client.lastMessageAt) || "—"}
                    {client.unreadCount > 0 ? (
                      <Badge className="ml-2" variant="secondary">
                        {client.unreadCount} new
                      </Badge>
                    ) : null}
                  </td>
                  <td>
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
    </Page>
  );
}
