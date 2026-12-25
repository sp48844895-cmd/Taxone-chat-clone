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
import type { UnifiedPartyRow } from "@/lib/types";

import { api } from "./api";

type Draft = { name: string; gstin: string; phone: string; email: string };

export function PartyEditDialog({
  open,
  onOpenChange,
  row,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  row: UnifiedPartyRow | null;
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open && row?.partyId ? (
          <PartyEditForm key={row.partyId} row={row} onClose={() => onOpenChange(false)} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PartyEditForm({
  row,
  onClose,
  onSaved,
}: {
  row: UnifiedPartyRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({
    name: row.name,
    gstin: row.gstin,
    phone: row.phoneDisplay || row.phone,
    email: row.email,
  });
  const [pending, setPending] = useState(false);

  async function save() {
    if (!row.partyId) return;
    setPending(true);
    try {
      await api(`/api/parties/${row.partyId}`, {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      toast.success("Party updated.");
      onSaved();
      onClose();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save the party.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit party</DialogTitle>
        <DialogDescription>Books: {row.bookName}. Voucher party names update when you rename.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 py-2">
        <div className="grid gap-1.5">
          <Label htmlFor="party-name">Name</Label>
          <Input id="party-name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="party-phone">Phone</Label>
          <Input id="party-phone" value={draft.phone} onChange={(e) => setDraft((d) => ({ ...d, phone: e.target.value }))} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="party-gstin">GSTIN</Label>
          <Input id="party-gstin" value={draft.gstin} onChange={(e) => setDraft((d) => ({ ...d, gstin: e.target.value }))} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="party-email">Email</Label>
          <Input id="party-email" value={draft.email} onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))} />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button onClick={() => void save()} disabled={pending || !draft.name.trim()}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}