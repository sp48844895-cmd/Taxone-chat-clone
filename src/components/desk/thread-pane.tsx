"use client";

import { ArrowLeft, FileSpreadsheet, Send } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { defaultTemplateValues, formatDayLabel, formatMessageTime, roleLabel, statusLabel, typeLabel } from "@/lib/format";
import { renderTemplate } from "@/lib/templates";
import type { ClientView, MessageView, SessionView, TemplateView } from "@/lib/types";

import { parseAccountingMessage } from "@/lib/desk/parse-accounting-message";

import { api } from "./api";
import { AccountingMessageCard } from "./accounting-message-card";
import { ClientPanel } from "./client-panel";
import { MessageBody } from "./message-body";

const WINDOW_MS = 24 * 60 * 60 * 1000;

export function ThreadPane({
  client,
  messages,
  session,
  onBack,
  onRefresh,
  onNotesSaved,
}: {
  client: ClientView;
  messages: MessageView[];
  session: SessionView;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onNotesSaved: (client: ClientView) => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const lastId = messages.at(-1)?.id;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [client.id, lastId]);

  const lastInbound = useMemo(
    () => [...messages].reverse().find((message) => message.direction === "INBOUND") ?? null,
    [messages],
  );
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (session.whatsapp.mode !== "live") {
      return;
    }
    const tick = () => setNow(Date.now());
    const kick = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60_000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [session.whatsapp.mode]);
  const windowClosed =
    session.whatsapp.mode === "live" &&
    now !== null &&
    (!lastInbound || now - new Date(lastInbound.createdAt).getTime() > WINDOW_MS);
  const groups = groupByDay(messages);
  const lastOutbound = [...messages].reverse().find((message) => message.direction === "OUTBOUND" && message.author);

  async function sendText() {
    const body = draft.trim();
    if (!body || sending) {
      return;
    }
    setSending(true);
    try {
      await api("/api/messages", {
        method: "POST",
        body: JSON.stringify({ clientId: client.id, body }),
      });
      setDraft("");
      await onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send.");
      await onRefresh();
    } finally {
      setSending(false);
    }
  }

  async function simulatePayload(payload: string) {
    const body = payload.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await api("/api/mock/inbound", {
        method: "POST",
        body: JSON.stringify({ clientId: client.id, kind: "text", body }),
      });
      await onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not simulate a reply.");
    } finally {
      setSending(false);
    }
  }

  async function simulate(kind: "text" | "document") {
    const body =
      kind === "text"
        ? draft.trim() || "Received. I will share the pending papers on this chat today."
        : draft.trim();
    setSending(true);
    try {
      await api("/api/mock/inbound", {
        method: "POST",
        body: JSON.stringify({ clientId: client.id, kind, body }),
      });
      if (kind === "text") {
        setDraft("");
      }
      await onRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not simulate a reply.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="inbox-thread">
      <header className="inbox-thread-head">
        <div className="flex min-w-0 items-start gap-2">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={onBack} aria-label="Back to clients">
            <ArrowLeft />
          </Button>
          <div className="min-w-0">
            <h2 className="inbox-thread-title">{client.name}</h2>
            <p className="inbox-thread-sub">
              {client.phoneDisplay}
              {client.gstin ? ` · ${client.gstin}` : " · No GSTIN"}
            </p>
            <p className="inbox-thread-hint">
              {lastOutbound?.author
                ? `Last team reply by ${lastOutbound.author.name}`
                : "No one on the team has replied yet"}
            </p>
          </div>
        </div>
        <Sheet>
          <SheetTrigger
            render={<Button variant="outline" size="sm" className="xl:hidden" />}
          >
            Details
          </SheetTrigger>
          <SheetContent className="w-full sm:max-w-sm">
            <SheetHeader>
              <SheetTitle>{client.name}</SheetTitle>
            </SheetHeader>
            <ClientPanel key={client.id} client={client} messages={messages} onSaved={onNotesSaved} />
          </SheetContent>
        </Sheet>
      </header>
      {windowClosed ? (
        <p className="inbox-window-banner">
          The 24-hour WhatsApp reply window is closed. A free-form text will be rejected. Send an approved template.
        </p>
      ) : null}
      <div className="inbox-messages" aria-label={`Conversation with ${client.name}`}>
        {messages.length === 0 ? (
          <div className="inbox-empty">
            <div>
              <p className="inbox-empty-title">No messages yet</p>
              <p className="inbox-empty-sub">
                Send a template to open the thread, or simulate an inbound message in mock mode.
              </p>
            </div>
          </div>
        ) : (
          <div className="inbox-messages-inner">
            {groups.map((group) => (
              <div key={group.label} className="flex flex-col gap-2">
                <p className="inbox-day-label">{group.label}</p>
                {group.messages.map((message) => (
                  <Bubble
                    key={message.id}
                    message={message}
                    onQuickReply={session.whatsapp.mode === "mock" && !sending ? simulatePayload : undefined}
                  />
                ))}
              </div>
            ))}
            <div ref={endRef} />
          </div>
        )}
      </div>
      {session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN" ? null : (
        <form
          className="inbox-composer"
          onSubmit={(event) => {
            event.preventDefault();
            void sendText();
          }}
        >
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={windowClosed ? "Window closed. Use a template." : `Reply to ${client.name}`}
            className="min-h-16 bg-background"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendText();
              }
            }}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setTemplatesOpen(true)}>
                Template
              </Button>
              {session.whatsapp.mode === "mock" ? (
                <>
                  <Button type="button" variant="outline" size="sm" disabled={sending} onClick={() => void simulate("text")}>
                    Simulate reply
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={sending} onClick={() => void simulate("document")}>
                    Simulate Excel
                  </Button>
                </>
              ) : null}
            </div>
            <Button type="submit" disabled={sending || !draft.trim()}>
              <Send />
              {sending ? "Sending…" : "Send"}
            </Button>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Enter sends. Shift+Enter adds a line. The reply is stored under your name.</p>
        </form>
      )}
      <TemplateDialog
        open={templatesOpen}
        onOpenChange={setTemplatesOpen}
        client={client}
        session={session}
        onSent={async () => {
          setTemplatesOpen(false);
          await onRefresh();
        }}
      />
    </section>
  );
}

function Bubble({
  message,
  onQuickReply,
}: {
  message: MessageView;
  onQuickReply?: (payload: string) => void;
}) {
  const outbound = message.direction === "OUTBOUND";
  const label = statusLabel(message.status);
  const accounting =
    !message.media && message.type !== "TEMPLATE" ? parseAccountingMessage(message.body) : null;
  const rowClass = `inbox-msg-row ${outbound ? "inbox-msg-row--out" : "inbox-msg-row--in"}${accounting ? " inbox-msg-row--card" : ""}`;

  return (
    <div className={rowClass}>
      {outbound && message.author ? (
        <p className="inbox-msg-sender">
          {message.author.name} · {roleLabel(message.author.role)}
        </p>
      ) : null}
      {outbound && !message.author ? <p className="inbox-msg-sender">Easy Tally · System</p> : null}
      {!outbound ? <p className="inbox-msg-sender">Customer</p> : null}
      {accounting ? (
        <AccountingMessageCard text={message.body} outbound={outbound} />
      ) : (
        <div
          className={`inbox-bubble ${outbound ? "inbox-bubble--out" : "inbox-bubble--in"}${message.status === "FAILED" ? " inbox-bubble--failed" : ""}`}
        >
          {message.type === "TEMPLATE" && message.templateName ? (
            <p className="mb-1 text-[10px] tracking-wide text-muted-foreground uppercase">Template · {message.templateName}</p>
          ) : null}
          <MessageBody text={message.body} buttonReply={message.buttonReply} onQuickReply={onQuickReply} />
          {message.media ? (
            <div className="mt-2 flex items-center gap-2 rounded-lg bg-background/80 px-2 py-2">
              <FileSpreadsheet className="size-4 text-primary" />
              <div>
                {message.media.stored ? (
                  <a className="text-xs font-medium underline" href={`/api/messages/${message.id}/file`}>
                    {message.media.filename || "Voucher PDF"}
                  </a>
                ) : (
                  <p className="text-xs font-medium">{message.media.filename || typeLabel(message.type)}</p>
                )}
                <p className="text-[11px] text-muted-foreground">
                  {message.media.stored ? "PDF sent on WhatsApp" : `${message.media.mime || "file"} · metadata only, bytes wait for storage`}
                </p>
              </div>
            </div>
          ) : null}
          {message.error ? <p className="mt-1 text-xs text-destructive">{message.error}</p> : null}
        </div>
      )}
      <p className="inbox-msg-meta">
        {formatMessageTime(message.createdAt)}
        {label ? ` · ${label}` : ""}
      </p>
    </div>
  );
}

function groupByDay(messages: MessageView[]): { label: string; messages: MessageView[] }[] {
  const groups: { label: string; messages: MessageView[] }[] = [];
  for (const message of messages) {
    const label = formatDayLabel(message.createdAt);
    const current = groups[groups.length - 1];
    if (!current || current.label !== label) {
      groups.push({ label, messages: [message] });
    } else {
      current.messages.push(message);
    }
  }
  return groups;
}

function TemplateDialog({
  open,
  onOpenChange,
  client,
  session,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientView;
  session: SessionView;
  onSent: () => Promise<void>;
}) {
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    api<{ templates: TemplateView[] }>("/api/templates")
      .then((payload) => {
        if (cancelled) {
          return;
        }
        setTemplates(payload.templates);
        const first = payload.templates[0];
        if (first) {
          setTemplateId(first.id);
          setValues(defaultTemplateValues(first.params, client.name, session.user.name, session.workspace.name));
        }
      })
      .catch(() => {
        if (!cancelled) {
          toast.error("Could not load templates.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, client.name, session.user.name, session.workspace.name]);

  const selected = templates.find((template) => template.id === templateId) ?? null;
  const preview = selected ? renderTemplate(selected.body, values) : "";

  function choose(id: string) {
    setTemplateId(id);
    const template = templates.find((item) => item.id === id);
    if (template) {
      setValues(defaultTemplateValues(template.params, client.name, session.user.name, session.workspace.name));
    }
  }

  async function send() {
    if (!selected) {
      return;
    }
    setPending(true);
    try {
      await api("/api/messages/template", {
        method: "POST",
        body: JSON.stringify({ clientId: client.id, templateId: selected.id, params: values }),
      });
      toast.success("Template sent.");
      await onSent();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send the template.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send an approved template</DialogTitle>
          <DialogDescription>
            In live mode the name and language must match a template approved in WhatsApp Manager. Mock mode stores the rendered text.
          </DialogDescription>
        </DialogHeader>
        {templates.length === 0 ? (
          <p className="text-sm text-muted-foreground">This workspace has no templates yet.</p>
        ) : (
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="template">Template</Label>
              <Select
                value={templateId}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    choose(value);
                  }
                }}
              >
                <SelectTrigger id="template" className="w-full">
                  <SelectValue placeholder="Choose a template" />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name} · {template.language}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selected?.params.map((param) => (
              <div key={param.key} className="grid gap-1.5">
                <Label htmlFor={`param-${param.key}`}>{param.label}</Label>
                <Input
                  id={`param-${param.key}`}
                  value={values[param.key] ?? ""}
                  placeholder={param.placeholder}
                  onChange={(event) => setValues((current) => ({ ...current, [param.key]: event.target.value }))}
                />
              </div>
            ))}
            <div className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{preview}</div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void send()} disabled={pending || !selected}>
            {pending ? "Sending…" : "Send template"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
