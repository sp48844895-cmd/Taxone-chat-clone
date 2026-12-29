"use client";

import "@/styles/easy-tally-admin.css";
import "@/styles/desk-theme-bridge.css";
import "@/styles/inbox-screen.css";

import {
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  ChevronDown,
  Coins,
  HardDrive,
  Heart,
  HelpCircle,
  Home,
  Inbox,
  LogOut,
  Menu,
  MessageCircle,
  Moon,
  Package,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Settings,
  ShoppingCart,
  Sun,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { initials, roleLabel } from "@/lib/format";
import { cn } from "cn";
import type { SessionView } from "@/lib/types";

import { APP_PATH, appHref, type AppModule } from "@/lib/app-route";

import { api } from "./api";

const SessionContext = createContext<SessionView | null>(null);

export function useSession(): SessionView {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("Desk session is not ready.");
  }
  return session;
}

type NavDef = {
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  external?: boolean;
  match?: (pathname: string, search: URLSearchParams) => boolean;
};

function gstNav(view: string, item: Omit<NavDef, "href" | "match">): NavDef {
  return {
    ...item,
    href: appHref("gst", view === "dashboard" ? "dashboard" : view),
    match: (_pathname, search) =>
      search.get("m") === "gst" &&
      (view === "dashboard" ? !search.get("v") || search.get("v") === "dashboard" : search.get("v") === view),
  };
}

function deskNav(module: AppModule, item: Omit<NavDef, "href" | "match">): NavDef {
  return {
    ...item,
    href: appHref(module),
    match: (_pathname, search) => search.get("m") === module,
  };
}

/** One app route (`/app`) — each item shows only its own data. */
const CORE_NAV: NavDef[] = [
  deskNav("inbox", { id: "inbox", label: "WhatsApp Inbox", icon: Inbox }),
  gstNav("dashboard", { id: "dashboard", label: "Dashboard", icon: Home }),
  deskNav("sales", { id: "sales", label: "Sales", icon: TrendingUp }),
  gstNav("new", { id: "new", label: "New Invoice", icon: Plus }),
  deskNav("purchases", { id: "purchases", label: "Purchase Entry", icon: ShoppingCart }),
  deskNav("expenses", { id: "expenses", label: "Expenses", icon: Wallet }),
  deskNav("clients", { id: "clients", label: "Clients", icon: Users }),
  deskNav("products", { id: "products", label: "Products", icon: Package }),
  deskNav("invoice", { id: "invoice", label: "New invoice (books)", icon: Plus }),
  deskNav("books", { id: "books", label: "All vouchers", icon: BookOpen }),
  deskNav("gstbooks", { id: "gstbooks", label: "GST from books", icon: Calculator }),
  deskNav("collections", { id: "collections", label: "Collections", icon: Wallet }),
  deskNav("entryapprovals", { id: "entryapprovals", label: "Entry approvals", icon: UserCheck }),
  deskNav("tally", { id: "tally", label: "Tally sync", icon: RefreshCw }),
  gstNav("recurring", { id: "recurring", label: "Recurring", icon: RefreshCw }),
  gstNav("receipts", { id: "receipts", label: "Receipts", icon: Receipt }),
  gstNav("reports", { id: "reports", label: "Reports", icon: BarChart3 }),
  gstNav("filing", { id: "filing", label: "GST Returns", icon: BookOpen }),
  gstNav("incometax", { id: "incometax", label: "Income Tax", icon: Calculator }),
  deskNav("ai", { id: "aiusage", label: "AI Usage", icon: Coins }),
  {
    id: "guide",
    href: "https://docs.easytally.in/",
    label: "User Guide",
    icon: HelpCircle,
    external: true,
  },
];

const PLATFORM_NAV: NavDef[] = [
  deskNav("approvals", { id: "approvals", label: "Approvals", icon: UserCheck }),
  deskNav("customers", { id: "customers", label: "Customers", icon: Building2 }),
  deskNav("whatsapp", { id: "whatsapp", label: "WhatsApp Settings", icon: MessageCircle }),
];

function navFor(session: SessionView, pending: number, entryPending: number): NavDef[] {
  const role = session.user.role;
  if (role === "CLIENT") {
    return [deskNav("portal", { id: "portal", label: "My Books", icon: BookOpen })];
  }

  const items = CORE_NAV.map((item) => (item.id === "entryapprovals" && entryPending > 0 ? { ...item, badge: entryPending } : item));
  if (role === "SUPER_ADMIN") {
    const platform = PLATFORM_NAV.map((item) =>
      item.id === "approvals" && pending > 0 ? { ...item, badge: pending } : item,
    );
    return [...platform, ...items];
  }
  if (role === "ADMIN" && session.workspace.customer) {
    return [...items, deskNav("settings", { id: "settings", label: "Team settings", icon: Settings })];
  }
  return items;
}

function isActive(item: NavDef, pathname: string, search: URLSearchParams): boolean {
  if (item.external) return false;
  if (pathname !== APP_PATH) return false;
  if (item.match) return item.match(pathname, search);
  return false;
}

function applyDeskTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  if (dark) {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  window.localStorage.setItem("practiq-theme", dark ? "dark" : "light");
}

export function Shell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [session, setSession] = useState<SessionView | null>(null);
  const [pending, setPending] = useState(0);
  const [entryPending, setEntryPending] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarAutoHide, setSidebarAutoHide] = useState(false);
  const [dark, setDark] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.body.classList.add("easy-tally-active");
    return () => {
      document.body.classList.remove("easy-tally-active");
    };
  }, []);

  useEffect(() => {
    const storedHide = window.localStorage.getItem("easy-tally-sidebar-autohide") === "1";
    const storedDark = window.localStorage.getItem("practiq-theme") === "dark";
    const timer = window.setTimeout(() => {
      setSidebarAutoHide(storedHide);
      setDark(storedDark);
      applyDeskTheme(storedDark);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<SessionView>("/api/auth/me")
      .then((next) => {
        if (cancelled) return;
        setSession(next);
        if (next.user.role === "CLIENT" && !window.location.pathname.startsWith("/portal")) {
          router.replace("/portal");
        }
        if (next.user.role !== "CLIENT") {
          api<{ intents: unknown[] }>("/api/intents?status=pending")
            .then((inbox) => !cancelled && setEntryPending(inbox.intents.length))
            .catch(() => undefined);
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
    };
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => setNavOpen(false), 0);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!profileMenuRef.current?.contains(e.target as Node)) {
        setShowProfileMenu(false);
      }
    }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
    router.refresh();
  }

  function toggleSidebarAutoHide(next: boolean) {
    setSidebarAutoHide(next);
    window.localStorage.setItem("easy-tally-sidebar-autohide", next ? "1" : "0");
  }

  function toggleDark() {
    const next = !dark;
    setDark(next);
    applyDeskTheme(next);
  }

  function closeNavAfterPick(e: React.MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("a")) setNavOpen(false);
  }

  if (!session) {
    return (
      <div className="server-down-overlay" style={{ position: "fixed", inset: 0, zIndex: 9999 }}>
        <div style={{ textAlign: "center" }}>
          <p className="sidebar-title" style={{ fontSize: "1.75rem" }}>
            Easy Tally
          </p>
          <p className="server-down-waiting" style={{ marginTop: "0.75rem" }}>
            <span className="server-down-spinner" />
            Opening your books…
          </p>
        </div>
      </div>
    );
  }

  const navItems = navFor(session, pending, entryPending);
  const businessName = session.workspace.name || "My Business";
  const module = searchParams.get("m");
  const view = searchParams.get("v");
  const onGst = pathname === APP_PATH && module === "gst";
  const supportActive = onGst && view === "support";
  const controlActive = onGst && view === "controlpanel";
  const gstSettingsActive = onGst && view === "settings";
  const teamSettingsActive = pathname === APP_PATH && module === "settings";
  const settingsActive = gstSettingsActive || teamSettingsActive;
  const contentFlush =
    module === "inbox" || module === "gst" || module === "purchases" || module === "expenses" || module === "products";
  const serverStatus = session.whatsapp.mode === "live" ? "online" : "checking";

  return (
    <SessionContext.Provider value={session}>
      <div
        className={cn(
          "app-layout",
          sidebarAutoHide && "sidebar-autohide",
          module === "inbox" && "inbox-module",
        )}
      >
        <div className="mobile-topbar">
          <button type="button" className="mobile-topbar-btn" onClick={() => setNavOpen(true)} aria-label="Open menu" aria-expanded={navOpen}>
            <Menu size={22} />
          </button>
          <span className="mobile-topbar-title">Easy Tally</span>
          <span className="mobile-topbar-business">{businessName}</span>
        </div>

        {navOpen ? <div className="sidebar-backdrop" onClick={() => setNavOpen(false)} aria-hidden="true" /> : null}

        <aside className={`sidebar${navOpen ? " sidebar-open" : ""}`} onClick={closeNavAfterPick}>
          <div className="sidebar-brand">
            <div className="sidebar-logo" aria-hidden="true">
              ET
            </div>
            <div>
              <h2 className="sidebar-title">Easy Tally</h2>
              <p className="sidebar-subtitle">GST billing · Practiq</p>
            </div>
            <button
              type="button"
              className={`sidebar-autohide-toggle${sidebarAutoHide ? " on" : ""}`}
              aria-pressed={sidebarAutoHide}
              aria-label="Auto-hide menu"
              title={sidebarAutoHide ? "Keep this menu open" : "Auto-hide this menu: icons only, opens on hover"}
              onClick={(e) => {
                e.stopPropagation();
                toggleSidebarAutoHide(!sidebarAutoHide);
              }}
            >
              <Menu size={18} />
            </button>
          </div>

          <div className="profile-switcher" ref={profileMenuRef} style={{ position: "relative" }}>
            <div className="profile-switcher-row">
              <button type="button" className="profile-switcher-btn" style={{ cursor: "default" }} title={businessName}>
                <Building2 size={14} />
                <span className="profile-switcher-name">{businessName}</span>
                <ChevronDown size={13} style={{ marginLeft: "auto", opacity: 0.35 }} />
              </button>
              <Link href={appHref("gst", "settings")} className="profile-switcher-edit" title="Business profile (GST)" onClick={() => setShowProfileMenu(false)}>
                <Pencil size={13} />
              </Link>
            </div>
            {showProfileMenu ? (
              <div className="profile-switcher-menu">
                <button type="button" className="profile-switcher-item active">
                  {businessName}
                </button>
                <button type="button" className="profile-switcher-item profile-switcher-manage" onClick={() => router.push(appHref("gst", "settings"))}>
                  Manage profiles…
                </button>
              </div>
            ) : null}
          </div>

          <nav className="sidebar-nav">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(item, pathname, searchParams);
              const className = `nav-btn${active ? " nav-btn-active" : ""}`;
              const content = (
                <>
                  <Icon size={18} /> {item.label}
                  {item.badge ? (
                    <span
                      className="nav-badge"
                      style={{
                        marginLeft: "auto",
                        minWidth: 18,
                        height: 18,
                        padding: "0 5px",
                        borderRadius: 9,
                        background: "var(--danger)",
                        color: "#fff",
                        fontSize: "0.65rem",
                        fontWeight: 700,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </>
              );
              if (item.external) {
                return (
                  <a key={item.id} href={item.href} className={className} target="_blank" rel="noreferrer">
                    {content}
                  </a>
                );
              }
              return (
                <Link key={item.id} href={item.href} className={className} aria-current={active ? "page" : undefined}>
                  {content}
                </Link>
              );
            })}

            <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
              <button type="button" className="nav-btn" title="Notifications (coming soon)" style={{ position: "relative" }}>
                <Bell size={18} />
                Notifications
              </button>
              <button type="button" className="nav-btn" onClick={toggleDark} title={dark ? "Light Mode" : "Dark Mode"}>
                {dark ? <Sun size={18} /> : <Moon size={18} />}
                {dark ? "Light Mode" : "Dark Mode"}
              </button>
              <Link href={appHref("gst", "support")} className={`nav-btn nav-btn-support${supportActive ? " nav-btn-support-active" : ""}`} title="Support">
                <Heart size={18} /> Support &amp; About
              </Link>
              <Link href={appHref("gst", "controlpanel")} className={`nav-btn${controlActive ? " nav-btn-active" : ""}`} title="Backup &amp; control">
                <HardDrive size={18} /> Control Panel
              </Link>
              <Link href={appHref("gst", "settings")} className={`nav-btn${gstSettingsActive ? " nav-btn-active" : ""}`}>
                <Settings size={18} /> Settings
              </Link>
              <button type="button" className="nav-btn" onClick={() => void logout()} title="Sign out">
                <LogOut size={18} />
                Sign out ({initials(session.user.name)})
              </button>
              <div className={`server-status server-status-${serverStatus}`}>
                <span className="server-status-dot" />
                {serverStatus === "online" ? "WhatsApp Live" : session.whatsapp.mode === "mock" ? "WhatsApp Mock" : "Connecting…"}
              </div>
              <p style={{ fontSize: "0.68rem", color: "#64748b", padding: "0 0.5rem", textAlign: "center" }}>{roleLabel(session.user.role)}</p>
            </div>
          </nav>
        </aside>

        <div className={cn("main-content", contentFlush && "main-content-flush")}>{children}</div>
      </div>
    </SessionContext.Provider>
  );
}