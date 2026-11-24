"use client";

import { useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ClientView } from "@/lib/types";

import { api } from "./api";

type Draft = {
  name: string;
  phone: string;
  gstin: string;
  notes: string;
};

const EMPTY: Draft = { name: "", phone: "", gstin: "", notes: "" };

export function ClientDialog({
  open,
  onOpenChange,
  client,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientView | null;
  onSaved: (client: ClientView) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? (
          <ClientDialogForm
            key={client?.id ?? "new"}
            client={client}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ClientDialogForm({
  client,
  onClose,
  onSaved,
}: {
  client: ClientView | null;
  onClose: () => void;
  onSaved: (client: ClientView) => void;
}) {
  const [draft, setDraft] = useState<Draft>(
    client
      ? { name: client.name, phone: client.phoneDisplay, gstin: client.gstin ?? "", notes: client.notes }
      : EMPTY,
  );
  const [pending, setPending] = useState(false);

  function update(partial: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...partial }));
  }

  async function save() {
    setPending(true);
    try {
      const payload = {
        name: draft.name,
        phone: draft.phone,
        gstin: draft.gstin,
        notes: draft.notes,
      };
      const result = client
        ? await api<{ client: ClientView }>(`/api/clients/${client.id}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          })
        : await api<{ client: ClientView }>("/api/clients", {
            method: "POST",
            body: JSON.stringify(payload),
          });
      toast.success(client ? "Client updated." : "Client added.");
      onSaved(result.client);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the client.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{client ? "Edit client" : "Add client"}</DialogTitle>
        <DialogDescription>
          Phone is how WhatsApp messages find this client. GSTIN is optional for composition dealers and individuals.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="client-name">Name</Label>
          <Input
            id="client-name"
            value={draft.name}
            onChange={(event) => update({ name: event.target.value })}
            placeholder="Mehta Traders"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="client-phone">WhatsApp number</Label>
          <Input
            id="client-phone"
            value={draft.phone}
            onChange={(event) => update({ phone: event.target.value })}
            placeholder="98200 11223"
            inputMode="tel"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="client-gstin">GSTIN</Label>
          <Input
            id="client-gstin"
            value={draft.gstin}
            onChange={(event) => update({ gstin: event.target.value.toUpperCase() })}
            placeholder="Optional"
            className="font-mono uppercase"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="client-notes">Notes</Label>
          <Textarea
            id="client-notes"
            value={draft.notes}
            onChange={(event) => update({ notes: event.target.value })}
            placeholder="Filing rhythm, who to chase, bank, anything the next person on the desk should know."
          />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button onClick={() => void save()} disabled={pending}>
          {pending ? "Saving…" : "Save client"}
        </Button>
      </DialogFooter>
    </>
  );
}
