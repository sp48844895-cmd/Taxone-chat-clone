"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import type { ClientView, MessageView } from "@/lib/types";

import { api } from "./api";
import { ClientDialog } from "./client-dialog";
import { ClientList, type InboxFilter } from "./client-list";
import { ClientPanel } from "./client-panel";
import { useSession } from "./shell";
import { ThreadPane } from "./thread-pane";

type InboxPayload = {
  clients: ClientView[];
  messages: MessageView[] | null;
};

export function InboxScreen() {
  const session = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedId = searchParams.get("c");
  const [clients, setClients] = useState<ClientView[]>([]);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [threadFor, setThreadFor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++requestId.current;
    const path = selectedId ? `/api/inbox?clientId=${encodeURIComponent(selectedId)}` : "/api/inbox";
    const payload = await api<InboxPayload>(path);
    if (current !== requestId.current) {
      return;
    }
    setClients(payload.clients);
    if (selectedId && payload.messages) {
      setMessages(payload.messages);
      setThreadFor(selectedId);
    }
    setReady(true);
    setError(null);
  }, [selectedId]);

  useEffect(() => {
    const run = () => {
      if (document.hidden) {
        return;
      }
      refresh().catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load the inbox.");
        setReady(true);
      });
    };
    const kick = window.setTimeout(run, 0);
    const timer = window.setInterval(run, 3000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (selectedId || clients.length === 0) {
      return;
    }
    if (!window.matchMedia("(min-width: 1024px)").matches) {
      return;
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set("c", clients[0].id);
    router.replace(`/inbox?${params.toString()}`, { scroll: false });
  }, [selectedId, clients, router, searchParams]);

  function selectClient(id: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    if (id) {
      params.set("c", id);
    } else {
      params.delete("c");
    }
    const queryString = params.toString();
    router.replace(queryString ? `/inbox?${queryString}` : "/inbox", { scroll: false });
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return clients;
    }
    return clients.filter((client) =>
      `${client.name} ${client.phone} ${client.gstin ?? ""}`.toLowerCase().includes(needle),
    );
  }, [clients, query]);

  const selected = clients.find((client) => client.id === selectedId) ?? null;
  const threadReady = selected && threadFor === selected.id ? messages : [];

  function replaceClient(next: ClientView) {
    setClients((current) => current.map((client) => (client.id === next.id ? next : client)));
  }

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-h-0 w-full border-r lg:block lg:w-80 lg:shrink-0 ${selectedId ? "hidden" : "block"}`}>
          {!ready ? (
            <div className="space-y-3 p-4">
              <div className="h-8 w-24 animate-pulse rounded bg-muted" />
              <div className="h-16 animate-pulse rounded bg-muted" />
              <div className="h-16 animate-pulse rounded bg-muted" />
            </div>
          ) : error && clients.length === 0 ? (
            <div className="p-4">
              <p className="text-sm text-destructive">{error}</p>
              <button type="button" className="mt-3 text-sm text-primary underline" onClick={() => void refresh()}>
                Try again
              </button>
            </div>
          ) : (
            <ClientList
              clients={visible}
              selectedId={selectedId}
              query={query}
              filter={filter}
              onQuery={setQuery}
              onFilter={setFilter}
              onSelect={(id) => selectClient(id)}
              onCreate={() => setCreating(true)}
            />
          )}
      </div>
      <div className={`min-w-0 flex-1 ${selectedId ? "flex" : "hidden lg:flex"}`}>
          {selected ? (
            <>
              <ThreadPane
                client={selected}
                messages={threadReady}
                session={session}
                onBack={() => selectClient(null)}
                onRefresh={async () => {
                  try {
                    await refresh();
                  } catch (caught) {
                    toast.error(caught instanceof Error ? caught.message : "Could not refresh.");
                  }
                }}
                onNotesSaved={replaceClient}
              />
              <div className="hidden xl:block">
                <ClientPanel key={selected.id} client={selected} messages={threadReady} onSaved={replaceClient} />
              </div>
            </>
          ) : (
            <div className="grid flex-1 place-items-center px-6 text-center">
              <div>
                <p className="font-display text-3xl">Pick a client</p>
                <p className="mt-2 max-w-sm text-sm text-muted-foreground">
                  The thread shows the history and which person on the team sent each reply.
                </p>
              </div>
            </div>
          )}
      </div>
      <ClientDialog
        open={creating}
        onOpenChange={setCreating}
        client={null}
        onSaved={(client) => {
          setClients((current) => [client, ...current.filter((item) => item.id !== client.id)]);
          selectClient(client.id);
        }}
      />
    </div>
  );
}
