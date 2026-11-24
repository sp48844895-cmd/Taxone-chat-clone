"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatListTime, roleLabel } from "@/lib/format";
import type { ClientView, MessageView } from "@/lib/types";

import { api } from "./api";

export function ClientPanel({
  client,
  messages,
  onSaved,
}: {
  client: ClientView;
  messages: MessageView[];
  onSaved: (client: ClientView) => void;
}) {
  const [notes, setNotes] = useState(client.notes);
  const [pending, setPending] = useState(false);

  const replies = messages.filter((message) => message.direction === "OUTBOUND" && message.author).slice(-4).reverse();

  async function saveNotes() {
    setPending(true);
    try {
      const result = await api<{ client: ClientView }>(`/api/clients/${client.id}`, {
        method: "PATCH",
        body: JSON.stringify({ notes }),
      });
      onSaved(result.client);
      toast.success("Notes saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save notes.");
    } finally {
      setPending(false);
    }
  }

  return (
    <aside className="flex h-full min-h-0 w-full flex-col gap-4 overflow-y-auto p-4 xl:w-80 xl:border-l xl:bg-card">
      <div>
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Client</p>
        <p className="mt-1 text-sm">{client.phoneDisplay}</p>
        <p className="mt-1 font-mono text-xs">{client.gstin ?? "No GSTIN on file"}</p>
      </div>
      <div>
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Who replied</p>
        {replies.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No team reply on this thread yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {replies.map((message) => (
              <li key={message.id} className="text-sm">
                <span className="font-medium">{message.author?.name}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {message.author ? roleLabel(message.author.role) : ""} · {formatListTime(message.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid gap-2">
        <label htmlFor={`notes-${client.id}`} className="text-xs tracking-wide text-muted-foreground uppercase">
          Notes
        </label>
        <Textarea id={`notes-${client.id}`} value={notes} onChange={(event) => setNotes(event.target.value)} className="min-h-28" />
        <Button size="sm" variant="outline" disabled={pending || notes === client.notes} onClick={() => void saveNotes()}>
          {pending ? "Saving…" : "Save notes"}
        </Button>
      </div>
    </aside>
  );
}
