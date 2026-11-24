"use client";

import { Plus, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatListTime, initials } from "@/lib/format";
import type { ClientView } from "@/lib/types";

export type InboxFilter = "all" | "unread" | "waiting";

export function ClientList({
  clients,
  selectedId,
  query,
  filter,
  onQuery,
  onFilter,
  onSelect,
  onCreate,
}: {
  clients: ClientView[];
  selectedId: string | null;
  query: string;
  filter: InboxFilter;
  onQuery: (value: string) => void;
  onFilter: (value: InboxFilter) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  const unread = clients.filter((client) => client.unreadCount > 0).length;
  const waiting = clients.filter((client) => client.preview?.direction === "INBOUND").length;
  const shown = clients.filter((client) => {
    if (filter === "unread") {
      return client.unreadCount > 0;
    }
    if (filter === "waiting") {
      return client.preview?.direction === "INBOUND";
    }
    return true;
  });
  const filters: { id: InboxFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: clients.length },
    { id: "unread", label: "Unread", count: unread },
    { id: "waiting", label: "Waiting", count: waiting },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="border-b px-4 py-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-2xl">Inbox</h1>
            <p className="text-xs text-muted-foreground">{unread === 0 ? "Nothing unread" : `${unread} unread`}</p>
          </div>
          <Button size="sm" onClick={onCreate}>
            <Plus />
            Client
          </Button>
        </div>
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Name, phone, GSTIN"
            className="pl-8"
            aria-label="Search clients"
          />
        </div>
        <div className="mt-3 flex gap-1">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => onFilter(item.id)}
              className={`rounded-full px-2.5 py-1 text-xs ${
                filter === item.id ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {item.label} {item.count}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 ? (
          <p className="px-4 py-8 text-sm text-muted-foreground">No clients match this view.</p>
        ) : (
          <ul>
            {shown.map((client) => {
              const selected = client.id === selectedId;
              return (
                <li key={client.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(client.id)}
                    className={`flex w-full gap-3 border-b px-4 py-3 text-left ${selected ? "bg-accent" : "hover:bg-muted/70"}`}
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-medium text-primary">
                      {initials(client.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-sm ${client.unreadCount > 0 ? "font-semibold" : "font-medium"}`}>
                          {client.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {formatListTime(client.preview?.createdAt ?? client.lastMessageAt)}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {client.preview
                          ? `${client.preview.direction === "OUTBOUND" ? `${client.preview.authorName ?? "Team"}: ` : ""}${client.preview.body}`
                          : "No messages yet"}
                      </span>
                      <span className="mt-1 flex items-center gap-2">
                        {client.gstin ? (
                          <span className="font-mono text-[10px] tracking-wide text-muted-foreground">{client.gstin}</span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">No GSTIN</span>
                        )}
                        {client.unreadCount > 0 ? (
                          <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">
                            {client.unreadCount}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
