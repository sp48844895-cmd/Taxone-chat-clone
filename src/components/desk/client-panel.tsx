"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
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
  const [tallyMode, setTallyMode] = useState(client.tallyMode);
  const [threshold, setThreshold] = useState(String(client.tallyConfidence));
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
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Tally posting</p>
        <label className="grid gap-1 text-sm">
          After a statement, bill, or register is extracted
          <select
            className="h-9 rounded-lg border bg-background px-2"
            value={tallyMode}
            onChange={(event) => setTallyMode(event.target.value === "REVIEW" ? "REVIEW" : "AUTO")}
          >
            <option value="AUTO">Post automatically</option>
            <option value="REVIEW">Hold every row for review</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Confidence needed to post
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={threshold}
            onChange={(event) => setThreshold(event.target.value)}
            className="h-9 rounded-lg border bg-background px-2"
          />
        </label>
        <label className="grid gap-1 text-sm">
          WhatsApp summary
          <select
            className="h-9 rounded-lg border bg-background px-2"
            value={summaryLanguage}
            onChange={(event) => setSummaryLanguage(event.target.value === "ENGLISH" ? "ENGLISH" : event.target.value === "HINDI" ? "HINDI" : "HINGLISH")}
          >
            <option value="HINGLISH">Hinglish</option>
            <option value="HINDI">Hindi</option>
            <option value="ENGLISH">English</option>
          </select>
        </label>
        <p className="text-xs text-muted-foreground">
          Rows below this score stay in review. After Tally accepts a bill, Practiq sends this client a PDF and a summary on their WhatsApp number. Hinglish is the default.
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            const tallyConfidence = Number(threshold);
            if (!Number.isFinite(tallyConfidence) || tallyConfidence < 0 || tallyConfidence > 1) {
              toast.error("Use a confidence between 0 and 1.");
              return;
            }
            setPending(true);
            void api<{ client: ClientView }>(`/api/clients/${client.id}`, {
              method: "PATCH",
              body: JSON.stringify({ tallyMode, tallyConfidence, summaryLanguage }),
            }).then(
              (result) => {
                onSaved(result.client);
                toast.success("Posting settings saved.");
              },
              (caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not save posting settings."),
            ).finally(() => setPending(false));
          }}
        >
          Save posting
        </Button>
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
      <div>
        <p className="text-xs tracking-wide text-muted-foreground uppercase">Assigned staff</p>
        {session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN" ? (
          <form
            className="mt-2 grid gap-2"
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
                  checked={assigned.includes(member.id)}
                  onChange={(event) => {
                    setAssigned((current) => event.target.checked
                      ? [...current, member.id]
                      : current.filter((id) => id !== member.id));
                  }}
                />
                {member.name}
              </label>
            ))}
            <Button type="submit" size="sm" variant="outline">Save assignments</Button>
          </form>
        ) : (
          <p className="mt-2 text-sm">{client.assignees.map((person) => person.name).join(", ") || "Assigned to you"}</p>
        )}
      </div>
    </aside>
  );
}
