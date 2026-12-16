"use client";

import {
  BookOpen,
  Building2,
  FileSpreadsheet,
  Inbox,
  LayoutDashboard,
  Landmark,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Coins,
  Package,
  ReceiptText,
  ScrollText,
  Settings,
  Sun,
  UserCheck,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";

import { initials, roleLabel } from "@/lib/format";
import type { SessionView } from "@/lib/types";
import { cn } from "cn";

import { api } from "./api";

const SessionContext = createContext<SessionView | null>(null);

export function useSession(): SessionView {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("Desk session is not ready.");
  }
  return session;
}

type NavItem = { href: string; label: string; icon: LucideIcon; badge?: number };
type NavGroup = { title?: string; items: NavItem[] };

const ITEMS: Record<string, NavItem> = {
  dashboard: { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  approvals: { href: "/approvals", label: "Approvals", icon: UserCheck },
  customers: { href: "/customers", label: "Customers", icon: Building2 },
  whatsapp: { href: "/whatsapp", label: "WhatsApp Settings", icon: MessageCircle },
  settings: { href: "/settings", label: "Settings", icon: Settings },
  inbox: { href: "/inbox", label: "Inbox", icon: Inbox },
  clients: { href: "/clients", label: "Clients", icon: Users },
  books: { href: "/books", label: "Books", icon: BookOpen },
  parties: { href: "/parties", label: "Parties", icon: Users },
  tally: { href: "/tally", label: "Tally Sync", icon: Landmark },
  statements: { href: "/statements", label: "Statements", icon: ScrollText },
  registers: { href: "/registers", label: "Reports", icon: FileSpreadsheet },
  outbox: { href: "/outbox", label: "Outbox", icon: Mail },
  portal: { href: "/portal", label: "Portal", icon: ReceiptText },
  money: { href: "/income-expense", label: "Income & Expense", icon: Wallet },
  stock: { href: "/stock", label: "Stock", icon: Package },
  aiUsage: { href: "/ai-usage", label: "AI Usage", icon: Coins },
};

const TITLES: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/approvals": "WhatsApp Approvals",
  "/customers": "Customers",
  "/whatsapp": "WhatsApp Settings",
  "/settings": "Settings",
  "/inbox": "WhatsApp Inbox",
  "/clients": "Clients",
  "/books": "Books & Vouchers",
  "/parties": "Parties",
  "/tally": "Tally Sync",
  "/statements": "Statements",
  "/registers": "Reports & Registers",
  "/outbox": "Outbox",
  "/portal": "My Books",
  "/income-expense": "Income & Expense",
  "/stock": "Stock",
  "/ai-usage": "AI Usage",
  "/income": "Income",
  "/expenses": "Expenses",
};

function navFor(session: SessionView, pending: number): NavGroup[] {
  const role = session.user.role;
  const pick = (...keys: string[]) => keys.map((key) => ITEMS[key]!);
  if (role === "CLIENT") return [{ items: pick("portal") }];
  if (role === "SUPER_ADMIN") {
    const main = pick("dashboard", "approvals", "customers", "whatsapp", "aiUsage", "settings").map((item) =>
      item.href === "/approvals" && pending > 0 ? { ...item, badge: pending } : item,
    );
    return [
      { items: main },
      { title: "Own desk", items: pick("inbox", "clients", "books", "money", "stock", "parties", "tally", "statements", "registers", "outbox") },
    ];
  }
  if (session.workspace.customer) {
    return [
      { items: pick("dashboard", "inbox", "books", "money", "stock", "parties", "registers", "statements") },
      { title: "More", items: role === "ADMIN" ? pick("tally", "aiUsage", "settings") : pick("tally") },
    ];
  }
  const items = pick("dashboard", "inbox", "clients", "books", "money", "stock", "parties", "tally", "statements", "registers");
  return [{ items: role === "ADMIN" ? [...items, ...pick("outbox", "aiUsage", "settings")] : items }];
}

function titleFor(pathname: string): string {
  const key = Object.keys(TITLES).find((path) => pathname === path || pathname.startsWith(path + "/"));
  return key ? TITLES[key]! : "Practiq";
}

export function Shell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<SessionView | null>(null);
  const [pending, setPending] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [dark, setDark] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setCollapsed(window.localStorage.getItem("practiq-sidebar") === "collapsed");
      setDark(document.documentElement.classList.contains("dark"));
    }, 0);
    api<SessionView>("/api/auth/me")
      .then((next) => {
        if (cancelled) return;
        setSession(next);
        if (next.user.role === "CLIENT" && !window.location.pathname.startsWith("/portal")) {
          router.replace("/portal");
        }
        if (next.user.role === "SUPER_ADMIN") {
          api<{ pending: unknown[] }>("/api/approvals")
            .then((queue) => !cancelled && setPending(queue.pending.length))
            .catch(() => undefined);
        }
      })
      .catch(() => {
        if (!cancelled) router.replace("/login");
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDrawer(false), 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
    router.refresh();
  }

  function toggleCollapsed() {
    setCollapsed((current) => {
      window.localStorage.setItem("practiq-sidebar", current ? "open" : "collapsed");
      return !current;
    });
  }

  function toggleDark() {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    window.localStorage.setItem("practiq-theme", next ? "dark" : "light");
    setDark(next);
  }

  if (!session) {
    return (
      <div className="grid h-dvh place-items-center bg-background">
        <div className="text-center">
          <p className="font-display text-4xl font-bold text-foreground">Practiq</p>
          <p className="mt-2 text-sm text-muted-foreground">Opening your books…</p>
        </div>
      </div>
    );
  }

  const groups = navFor(session, pending);
  const live = session.whatsapp.mode === "live";
  const narrow = collapsed && !drawer;

  return (
    <SessionContext.Provider value={session}>
      <div className="flex h-dvh overflow-hidden bg-background print:block print:h-auto print:overflow-visible print:bg-white">
        {drawer ? <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setDrawer(false)} /> : null}
        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-40 flex w-64 print:hidden flex-col justify-between border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[transform,width] duration-200 ease-[cubic-bezier(0.2,0,0,1)] lg:static lg:translate-x-0",
            drawer ? "translate-x-0" : "-translate-x-full",
            collapsed ? "lg:w-[72px]" : "lg:w-64",
          )}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
                  <Wallet className="size-5" />
                </span>
                <div className={cn("min-w-0", narrow && "lg:hidden")}>
                  <p className="font-display text-xl font-semibold leading-tight">Practiq</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {session.user.role === "SUPER_ADMIN" ? "Platform Console" : session.workspace.name}
                  </p>
                </div>
              </div>
              <button type="button" aria-label="Collapse sidebar" onClick={toggleCollapsed} className={cn("hidden rounded-lg p-1.5 text-muted-foreground hover:bg-sidebar-accent lg:inline-flex", narrow && "lg:hidden")}>
                <PanelLeftClose className="size-4" />
              </button>
              <button type="button" aria-label="Close menu" onClick={() => setDrawer(false)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-sidebar-accent lg:hidden">
                <X className="size-4" />
              </button>
            </div>
            {narrow ? (
              <button type="button" aria-label="Expand sidebar" onClick={toggleCollapsed} className="hidden rounded-lg p-2 text-muted-foreground hover:bg-sidebar-accent lg:inline-flex lg:justify-center">
                <PanelLeftOpen className="size-4" />
              </button>
            ) : null}
            <div className={cn("flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-bold tracking-[0.3px]", live ? "bg-whatsapp-container text-on-whatsapp-container" : "bg-warning-container text-on-warning-container", narrow && "lg:hidden")}>
              <span className={cn("size-2 shrink-0 rounded-full", live ? "bg-whatsapp" : "bg-warning")} />
              {live ? "WhatsApp Cloud API: Live" : "WhatsApp: Mock mode"}
            </div>
            <nav aria-label="Main navigation" className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
              {groups.map((group, index) => (
                <div key={group.title ?? index} className="flex flex-col gap-1">
                  {group.title ? <p className={cn("px-2 pb-1 text-[11px] font-bold tracking-[0.3px] text-muted-foreground uppercase", narrow && "lg:hidden")}>{group.title}</p> : null}
                  {group.items.map((item) => {
                    const active = pathname === item.href || pathname.startsWith(item.href + "/");
                    const Icon = item.icon;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        title={item.label}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-bold transition-colors duration-100",
                          active ? "bg-sidebar-primary text-sidebar-primary-foreground" : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
                          narrow && "lg:justify-center",
                        )}
                      >
                        <Icon className="size-[18px] shrink-0" />
                        <span className={cn("flex-1 truncate", narrow && "lg:hidden")}>{item.label}</span>
                        {item.badge ? (
                          <span className={cn("rounded-full px-1.5 text-[11px] font-bold", active ? "bg-primary-foreground text-primary" : "bg-primary text-primary-foreground", narrow && "lg:hidden")}>{item.badge}</span>
                        ) : null}
                      </Link>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>
          <div className="border-t border-sidebar-border p-4">
            <div className={cn("flex items-center gap-3", narrow && "lg:justify-center")}>
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground">{initials(session.user.name)}</span>
              <div className={cn("min-w-0", narrow && "lg:hidden")}>
                <p className="truncate text-sm font-bold">{session.user.name}</p>
                <p className="text-xs text-muted-foreground">{roleLabel(session.user.role)}</p>
              </div>
            </div>
            <button type="button" onClick={() => void logout()} title="Sign out" className={cn("mt-3 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm font-bold text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground", narrow && "lg:justify-center")}>
              <LogOut className="size-4" />
              <span className={cn(narrow && "lg:hidden")}>Sign out</span>
            </button>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col print:block">
          <header className="sticky top-0 z-20 flex h-16 print:hidden shrink-0 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
            <button type="button" aria-label="Open menu" className="rounded-lg p-2 text-muted-foreground hover:bg-muted lg:hidden" onClick={() => setDrawer(true)}>
              <Menu className="size-5" />
            </button>
            <h1 className="min-w-0 flex-1 truncate font-display text-2xl font-bold">{titleFor(pathname)}</h1>
            <span className="hidden max-w-56 truncate rounded-lg border bg-card px-3 py-1.5 text-xs font-bold text-muted-foreground sm:inline">{session.workspace.name}</span>
            <button type="button" aria-label={dark ? "Light mode" : "Dark mode"} onClick={toggleDark} className="rounded-lg p-2 text-muted-foreground hover:bg-muted">
              {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
            </button>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto print:overflow-visible">{children}</main>
        </div>
      </div>
    </SessionContext.Provider>
  );
}
