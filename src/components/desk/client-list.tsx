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
    <div className="inbox-list">
      <header className="inbox-list-head">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="inbox-list-title">Inbox</h1>
            <p className="inbox-list-sub">{unread === 0 ? "Nothing unread" : `${unread} unread conversation${unread === 1 ? "" : "s"}`}</p>
          </div>
          <Button size="sm" onClick={onCreate} className="h-8 shrink-0 px-2.5 text-xs">
            <Plus className="size-3.5" />
            Client
          </Button>
        </div>
        <div className="inbox-search-wrap relative">
          <Search aria-hidden className="size-4" />
          <Input
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Name, phone, GSTIN"
            className="inbox-search"
            aria-label="Search clients"
          />
        </div>
        <div className="inbox-filters">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => onFilter(item.id)}
              className="inbox-filter"
            >
              {item.label}
              <span className="inbox-filter-count">{item.count}</span>
            </button>
          ))}
        </div>
      </header>
      <div className="inbox-rows">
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
                    className={`inbox-row${selected ? " inbox-row--selected" : ""}`}
                  >
                    <span className="inbox-row-avatar" aria-hidden>
                      {initials(client.name)}
                    </span>
                    <span className="inbox-row-body">
                      <span className="inbox-row-top">
                        <span className={`inbox-row-name${client.unreadCount > 0 ? " inbox-row-name--unread" : ""}`}>
                          {client.name}
                        </span>
                        <span className="inbox-row-time">
                          {formatListTime(client.preview?.createdAt ?? client.lastMessageAt)}
                        </span>
                      </span>
                      <span className="inbox-row-preview">
                        {client.preview
                          ? `${client.preview.direction === "OUTBOUND" ? `${client.preview.authorName ?? "Team"}: ` : ""}${client.preview.body}`
                          : "No messages yet"}
                      </span>
                      <span className="inbox-row-meta">
                        <span className="inbox-row-gst">{client.gstin ?? "No GSTIN"}</span>
                        {client.unreadCount > 0 ? <span className="inbox-unread-badge">{client.unreadCount}</span> : null}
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
