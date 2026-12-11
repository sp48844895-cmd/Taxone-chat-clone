"use client";

import { Building2, Inbox, Landmark, LogOut, ScrollText, Settings, Table2, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { initials, roleLabel } from "@/lib/format";
import type { SessionView } from "@/lib/types";

import { api } from "./api";

const SessionContext = createContext<SessionView | null>(null);

export function useSession(): SessionView {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("Desk session is not ready.");
  }
  return session;
}

const NAV = [
  { href: "/inbox", label: "Inbox", icon: Inbox, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/clients", label: "Clients", icon: Users, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/books", label: "Books", icon: Landmark, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/parties", label: "Parties", icon: Users, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/customers", label: "Customers", icon: Building2, roles: ["SUPER_ADMIN"] },
  { href: "/approvals", label: "Approvals", icon: ScrollText, roles: ["SUPER_ADMIN"] },
  { href: "/tally", label: "Tally", icon: Landmark, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/statements", label: "Statements", icon: ScrollText, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/registers", label: "Registers", icon: Table2, roles: ["SUPER_ADMIN", "ADMIN", "STAFF"] },
  { href: "/whatsapp", label: "WhatsApp", icon: Settings, roles: ["SUPER_ADMIN"] },
  { href: "/outbox", label: "Outbox", icon: ScrollText, roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/settings", label: "Settings", icon: Settings, roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/portal", label: "Portal", icon: Inbox, roles: ["CLIENT"] },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<SessionView | null>(null);
  const visibleNav = NAV.filter((item) => !session || item.roles.includes(session.user.role));

  useEffect(() => {
    let cancelled = false;
    api<SessionView>("/api/auth/me")
      .then((next) => {
        if (!cancelled) {
          setSession(next);
          if (next.user.role === "CLIENT" && !window.location.pathname.startsWith("/portal")) {
            router.replace("/portal");
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          router.replace("/login");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
    router.refresh();
  }

  if (!session) {
    return (
      <div className="grid h-dvh place-items-center bg-background">
        <div className="text-center">
          <p className="font-display text-3xl text-foreground">Practiq</p>
          <p className="mt-2 text-sm text-muted-foreground">Opening the desk…</p>
        </div>
      </div>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <div className="flex h-dvh overflow-hidden bg-background">
        <aside className="hidden w-60 shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex">
          <div className="px-5 pt-6 pb-4">
            <p className="font-display text-3xl leading-none">Practiq</p>
            <p className="mt-3 text-sm text-sidebar-foreground/75">{session.workspace.name}</p>
            <p className="mt-1 text-xs tracking-wide text-sidebar-primary uppercase">
              {session.whatsapp.mode === "mock" ? "Mock WhatsApp" : "WhatsApp Cloud API"}
            </p>
          </div>
          <nav className="flex flex-1 flex-col gap-1 px-3">
            {visibleNav.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/80 hover:bg-sidebar-accent/80"
                  }`}
                >
                  <Icon className="size-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-sidebar-border p-4">
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-full bg-sidebar-accent text-xs font-medium">
                {initials(session.user.name)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm">{session.user.name}</p>
                <Badge variant="outline" className="mt-1 border-sidebar-border text-sidebar-foreground">
                  {roleLabel(session.user.role)}
                </Badge>
              </div>
            </div>
            <Button
              variant="ghost"
              className="mt-3 w-full justify-start text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
              onClick={() => void logout()}
            >
              <LogOut />
              Sign out
            </Button>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b bg-card px-4 py-3 md:hidden">
            <div>
              <p className="font-display text-xl leading-none">Practiq</p>
              <p className="text-xs text-muted-foreground">{session.workspace.name}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-16 md:pb-0">{children}</div>
        </div>
        <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t bg-card md:hidden">
          {visibleNav.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex flex-col items-center gap-1 py-2 text-xs ${active ? "text-primary" : "text-muted-foreground"}`}
              >
                <Icon className="size-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </SessionContext.Provider>
  );
}
