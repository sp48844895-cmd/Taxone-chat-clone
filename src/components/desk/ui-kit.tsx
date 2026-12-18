import type { LucideIcon } from "lucide-react";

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
  FAILED: { label: "Failed", variant: "error" }, CANCELLED: { label: "Cancelled", variant: "secondary" },
  CONFIRMED: { label: "Confirmed", variant: "info" },
};
export function StatusBadge({ status }: { status: string }) {
  const info = STATUS[status] ?? { label: status.charAt(0) + status.slice(1).toLowerCase(), variant: "secondary" as const };
  return <Badge variant={info.variant}>{info.label}</Badge>;
}

export function Panel({ title, subtitle, action, children, className }: { title?: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border bg-card", className)}>
      {title ? (
        <header className="flex flex-wrap items-start justify-between gap-2 border-b px-5 py-4">
          <div>
            <h2 className="font-display text-xl font-semibold leading-tight">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function StatCard({ label, value, hint, icon: Icon, tone = "primary", href }: { label: string; value: string; hint?: string; icon: LucideIcon; tone?: "primary" | "warning" | "info" | "whatsapp"; href?: string }) {
  const tones = {
    primary: "bg-success-container text-on-success-container",
    warning: "bg-warning-container text-on-warning-container",
    info: "bg-info-container text-on-info-container",
    whatsapp: "bg-whatsapp-container text-on-whatsapp-container",
  };
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold tracking-[0.2px] text-muted-foreground">{label}</p>
        <span className={cn("grid size-8 place-items-center rounded-lg", tones[tone])}>
          <Icon className="size-4" />
        </span>
      </div>
      <p className="num mt-3 font-display text-3xl font-bold leading-none">{value}</p>
      {hint ? <p className="mt-2 text-xs text-muted-foreground">{hint}</p> : null}
    </>
  );
  return href ? (
    <a href={href} className="rounded-xl border bg-card p-4 transition-colors hover:border-primary/60">{body}</a>
  ) : (
    <div className="rounded-xl border bg-card p-4">{body}</div>
  );
}

/** Standard page body: padded, centred, scrolls inside the shell. */
export function Page({ children, wide = false, className }: { children: React.ReactNode; wide?: boolean; className?: string }) {
  return <div className={cn("mx-auto grid w-full gap-6 px-4 py-6 md:px-6", wide ? "max-w-7xl" : "max-w-5xl", className)}>{children}</div>;
}
