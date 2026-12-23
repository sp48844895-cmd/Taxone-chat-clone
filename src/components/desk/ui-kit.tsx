import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "cn";

/** ₹1,24,500 with Indian grouping. */
export function inr(value: string | number | null | undefined, decimals = 0): string {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return "₹0";
  return "₹" + amount.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function shortDate(value: string): string {
  const date = new Date(value.length === 10 ? value + "T00:00:00" : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

const KIND: Record<string, string> = { SALES: "Sales", PURCHASE: "Purchase", PAYMENT: "Payment", RECEIPT: "Receipt", CONTRA: "Contra", CREDIT_NOTE: "Credit Note", DEBIT_NOTE: "Debit Note", JOURNAL: "Journal" };
export function kindLabel(kind: string): string {
  return KIND[kind] ?? kind.charAt(0) + kind.slice(1).toLowerCase();
}

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "info" | "error" | "secondary" }> = {
  PUSHED: { label: "Saved", variant: "success" },
  QUEUED: { label: "Saved", variant: "success" },
  DRAFT: { label: "Draft", variant: "warning" },
  FAILED: { label: "Failed", variant: "error" },
  CANCELLED: { label: "Cancelled", variant: "secondary" },
  CONFIRMED: { label: "Confirmed", variant: "info" },
};
export function StatusBadge({ status }: { status: string }) {
  const info = STATUS[status] ?? { label: status.charAt(0) + status.slice(1).toLowerCase(), variant: "secondary" as const };
  return <Badge variant={info.variant}>{info.label}</Badge>;
}

export function DeskHeading({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="page-header" style={{ marginBottom: 0 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h1 className="page-title">{title}</h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {action ? <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>{action}</div> : null}
    </div>
  );
}

export function Panel({ title, subtitle, action, children, className }: { title?: string; subtitle?: string; action?: ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("glass-panel overflow-hidden", className)}>
      {title ? (
        <header className="table-header" style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: "0.75rem" }}>
          <div>
            <h2 className="section-title" style={{ marginBottom: subtitle ? "0.25rem" : 0 }}>
              {title}
            </h2>
            {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

const STAT_ICON: Record<string, string> = {
  primary: "stat-icon-green",
  warning: "stat-icon",
  info: "stat-icon-purple",
  whatsapp: "stat-icon-blue",
};

const STAT_VALUE: Record<string, string> = {
  primary: "stat-value-green",
  warning: "",
  info: "stat-value-purple",
  whatsapp: "",
};

function StatCardBody({ label, value, hint, icon: Icon, tone }: { label: string; value: string; hint?: string; icon: LucideIcon; tone: "primary" | "warning" | "info" | "whatsapp" }) {
  return (
    <>
      <div className={cn("stat-icon", STAT_ICON[tone])}>
        <Icon size={22} />
      </div>
      <div style={{ minWidth: 0 }}>
        <p className="stat-label">{label}</p>
        <p className={cn("stat-value", STAT_VALUE[tone])}>{value}</p>
        {hint ? <p className="page-subtitle" style={{ marginTop: "0.35rem", fontSize: "0.75rem" }}>{hint}</p> : null}
      </div>
    </>
  );
}

export function StatCard({ label, value, hint, icon, tone = "primary", href }: { label: string; value: string; hint?: string; icon: LucideIcon; tone?: "primary" | "warning" | "info" | "whatsapp"; href?: string }) {
  if (href) {
    return (
      <a href={href} className="stat-card" style={{ textDecoration: "none", color: "inherit" }}>
        <StatCardBody label={label} value={value} hint={hint} icon={icon} tone={tone} />
      </a>
    );
  }
  return (
    <div className="stat-card">
      <StatCardBody label={label} value={value} hint={hint} icon={icon} tone={tone} />
    </div>
  );
}

/** Centred page column inside Easy Tally main-content (shell already pads). */
export function Page({ children, wide: _wide = false, className }: { children: React.ReactNode; wide?: boolean; className?: string }) {
  return <div className={cn("dashboard-container desk-page", className)}>{children}</div>;
}

export function StatsGrid({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("desk-stats-grid", className)}>{children}</section>;
}