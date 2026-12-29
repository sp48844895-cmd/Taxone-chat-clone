/** Single desk route — all modules live under `/app?m=…`. */
export const APP_PATH = "/app";

export type AppModule =
  | "books"
  | "inbox"
  | "clients"
  | "gst"
  | "sales"
  | "purchases"
  | "expenses"
  | "products"
  | "stock"
  | "registers"
  | "money"
  | "statements"
  | "ai"
  | "approvals"
  | "entryapprovals"
  | "tally"
  | "invoice"
  | "collections"
  | "gstbooks"
  | "customers"
  | "whatsapp"
  | "settings"
  | "portal"
  | "outbox";

export function appHref(module: AppModule, view?: string, extra?: Record<string, string>): string {
  const q = new URLSearchParams({ m: module });
  if (view) q.set("v", view);
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value) q.set(key, value);
    }
  }
  return `${APP_PATH}?${q.toString()}`;
}

export function inboxHref(clientId?: string | null): string {
  return appHref("inbox", undefined, clientId ? { c: clientId } : undefined);
}

export function booksHref(extra?: Record<string, string>): string {
  return appHref("books", undefined, extra);
}

export function legacyPathRedirect(pathname: string, search: URLSearchParams): string | null {
  if (pathname === APP_PATH) return null;

  const map: Record<string, { m: AppModule; v?: string }> = {
    "/books": { m: "books" },
    "/inbox": { m: "inbox" },
    "/clients": { m: "clients" },
    "/dashboard": { m: "gst", v: "dashboard" },
    "/gst-billing": { m: "gst" },
    "/stock": { m: "products" },
    "/registers": { m: "gst", v: "reports" },
    "/income-expense": { m: "expenses" },
    "/income": { m: "money" },
    "/expenses": { m: "expenses" },
    "/parties": { m: "gst", v: "parties" },
    "/recurring": { m: "gst", v: "recurring" },
    "/receipts": { m: "gst", v: "receipts" },
    "/gst-returns": { m: "gst", v: "filing" },
    "/income-tax": { m: "gst", v: "incometax" },
    "/support": { m: "gst", v: "support" },
    "/control-panel": { m: "gst", v: "controlpanel" },
    "/ai-usage": { m: "ai" },
    "/approvals": { m: "approvals" },
    "/customers": { m: "customers" },
    "/whatsapp": { m: "whatsapp" },
    "/settings": { m: "settings" },
    "/statements": { m: "statements" },
    "/outbox": { m: "outbox" },
    "/portal": { m: "portal" },
  };

  const hit = map[pathname];
  if (!hit) return null;

  let view = hit.v;
  if (pathname === "/gst-billing") {
    const legacyView = search.get("view");
    if (legacyView) view = legacyView;
  }
  if (pathname.startsWith("/books") && search.get("new") != null) {
    return appHref("gst", "new");
  }

  const extra: Record<string, string> = {};
  if (pathname === "/inbox") {
    const c = search.get("c");
    if (c) extra.c = c;
  }
  if (pathname === "/books") {
    const voucher = search.get("voucher");
    if (voucher) extra.voucher = voucher;
  }

  return appHref(hit.m, view, Object.keys(extra).length ? extra : undefined);
}