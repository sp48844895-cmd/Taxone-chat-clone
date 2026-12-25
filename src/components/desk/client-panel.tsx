"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatListTime, roleLabel } from "@/lib/format";
import type { ClientView, MessageView, TeamMember } from "@/lib/types";

import { api } from "./api";
import { useSession } from "./shell";

export function ClientPanel({
  client,
  messages,
  onSaved,
}: {
  client: ClientView;
  messages: MessageView[];
  onSaved: (client: ClientView) => void;
}) {
  const session = useSession();
  const [notes, setNotes] = useState(client.notes);
  const [summaryLanguage, setSummaryLanguage] = useState(client.summaryLanguage);
  const [pending, setPending] = useState(false);
  const [staff, setStaff] = useState<TeamMember[]>([]);
  const [assigned, setAssigned] = useState(client.assignees.map((person) => person.id));

  useEffect(() => {
    if (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN") {
      return;
    }
    const timer = window.setTimeout(() => {
      api<{ members: TeamMember[] }>("/api/team")
        .then((payload) => setStaff(payload.members.filter((member) => member.role === "STAFF")))
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [session.user.role]);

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

  async function saveLanguage() {
    setPending(true);
    try {
      const result = await api<{ client: ClientView }>(`/api/clients/${client.id}`, {
        method: "PATCH",
        body: JSON.stringify({ summaryLanguage }),
      });
      onSaved(result.client);
      toast.success("Language settings saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save settings.");
    } finally {
      setPending(false);
    }
  }

  return (
    <aside className="inbox-panel">
      <section className="inbox-panel-card">
        <p className="inbox-panel-label">Client</p>
        <p className="inbox-panel-value">{client.name}</p>
        <p className="inbox-panel-value mt-1">{client.phoneDisplay}</p>
        <p className="inbox-panel-mono">{client.gstin ?? "No GSTIN on file"}</p>
      </section>

      <section className="inbox-panel-card">
        <p className="inbox-panel-label">Who replied</p>
        {replies.length === 0 ? (
          <p className="inbox-panel-value text-muted-foreground">No team reply on this thread yet.</p>
        ) : (
          <ul className="inbox-panel-list">
            {replies.map((message) => (
              <li key={message.id}>
                <span className="font-medium">{message.author?.name}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {message.author ? roleLabel(message.author.role) : ""} · {formatListTime(message.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="inbox-panel-card">
        <p className="inbox-panel-label">WhatsApp language</p>
        <div className="grid gap-2">
          <Label htmlFor={`lang-${client.id}`} className="text-xs font-normal text-muted-foreground">
            Summary &amp; bot replies
          </Label>
          <Select
            value={summaryLanguage}
            onValueChange={(value) => {
              if (value === "ENGLISH" || value === "HINDI" || value === "HINGLISH") {
                setSummaryLanguage(value);
              }
            }}
          >
            <SelectTrigger id={`lang-${client.id}`} className="h-9 w-full text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="HINGLISH">Hinglish</SelectItem>
              <SelectItem value="HINDI">Hindi</SelectItem>
              <SelectItem value="ENGLISH">English</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground">Hinglish is the default for most shops.</p>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || summaryLanguage === client.summaryLanguage}
            onClick={() => void saveLanguage()}
          >
            Save language
          </Button>
        </div>
      </section>

      <section className="inbox-panel-card">
        <Label htmlFor={`notes-${client.id}`} className="inbox-panel-label">
          Notes
        </Label>
        <Textarea id={`notes-${client.id}`} value={notes} onChange={(event) => setNotes(event.target.value)} className="mt-1 min-h-24 text-sm" />
        <div className="inbox-panel-actions">
          <Button size="sm" variant="outline" disabled={pending || notes === client.notes} onClick={() => void saveNotes()}>
            {pending ? "Saving…" : "Save notes"}
          </Button>
        </div>
      </section>

      <section className="inbox-panel-card">
        <p className="inbox-panel-label">Assigned staff</p>
        {session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN" ? (
          <form
            className="mt-1 grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void api(`/api/clients/${client.id}/assignments`, {
                method: "PUT",
                body: JSON.stringify({ userIds: assigned }),
              }).then(
                () => toast.success("Assignments saved."),
                (caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not save assignments."),
              );
            }}
          >
            {staff.length === 0 ? <p className="text-sm text-muted-foreground">No staff members yet.</p> : null}
            {staff.map((member) => (
              <label key={member.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-[var(--primary)]"
                  checked={assigned.includes(member.id)}
                  onChange={(event) => {
                    setAssigned((current) =>
                      event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id),
                    );
                  }}
                />
                {member.name}
              </label>
            ))}
            <Button type="submit" size="sm" variant="outline">
              Save assignments
            </Button>
          </form>
        ) : (
          <p className="inbox-panel-value">{client.assignees.map((person) => person.name).join(", ") || "Assigned to you"}</p>
        )}
      </section>
    </aside>
  );
}
