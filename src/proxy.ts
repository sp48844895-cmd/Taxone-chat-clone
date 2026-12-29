import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { APP_PATH, legacyPathRedirect } from "@/lib/app-route";
import { sameOrigin } from "@/lib/security/rate-limit";
import { SESSION_COOKIE } from "@/lib/session";

const PROTECTED = [
  APP_PATH,
  "/dashboard",
  "/gst-billing",
  "/easy-tally",
  "/easy-tally-api",
  "/tally",
  "/inbox",
  "/clients",
  "/settings",
  "/statements",
  "/registers",
  "/whatsapp",
  "/books",
  "/approvals",
  "/customers",
  "/parties",
  "/outbox",
  "/portal",
  "/income-expense",
  "/income",
  "/expenses",
  "/stock",
  "/ai-usage",
];

/** Callers that sign in with their own secret or signature, not a browser cookie. */
const MACHINE_PATHS = ["/api/webhooks/", "/webhooks/", "/api/connector/", "/api/cron/"];

/**
 * True only when the request names an Origin that is none of this site's own
 * hosts. The public host is known from APP_URL or from the reverse proxy's
 * forwarded host. If neither is available the Host header may be the
 * proxy's internal address, which says nothing about the public name, so
 * the request is let through rather than breaking every form on the site.
 */
function crossSite(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("host");
  const forwarded = request.headers.get("x-forwarded-host");
  let configured: string | null = null;
  try {
    configured = process.env.APP_URL ? new URL(process.env.APP_URL).host : null;
  } catch {
    configured = null;
  }
  const own = [host, forwarded, configured].filter((value): value is string => Boolean(value));
  if (own.some((value) => sameOrigin(origin, value))) return false;
  const internalOnly = !forwarded && !configured && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host ?? "");
  return !internalOnly;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // A request that changes something must come from this site. Another
  // website making a logged-in browser post here is refused.
  if ((pathname.startsWith("/api/") || pathname.startsWith("/easy-tally-api")) && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const machine = MACHINE_PATHS.some((prefix) => pathname.startsWith(prefix));
    if (!machine && crossSite(request)) {
      return NextResponse.json({ error: "This request did not come from the app." }, { status: 403 });
    }
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);

  const legacy = legacyPathRedirect(pathname, request.nextUrl.searchParams);
  if (legacy) {
    const url = request.nextUrl.clone();
    const target = new URL(legacy, request.url);
    url.pathname = target.pathname;
    url.search = target.search;
    return NextResponse.redirect(url);
  }

  if (pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = hasSession ? APP_PATH : "/login";
    url.search = hasSession ? "m=inbox" : "";
    return NextResponse.redirect(url);
  }

  const isProtected = PROTECTED.some((path) => pathname === path || pathname.startsWith(`${path}/`));
  if (isProtected && !hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if ((pathname === "/login" || pathname === "/register") && hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = APP_PATH;
    url.search = "m=inbox";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/",
    "/api/:path*",
    "/app/:path*",
    "/dashboard/:path*",
    "/gst-billing/:path*",
    "/easy-tally/:path*",
    "/easy-tally-api/:path*",
    "/tally/:path*",
    "/inbox/:path*",
    "/clients/:path*",
    "/settings/:path*",
    "/statements/:path*",
    "/registers/:path*",
    "/whatsapp/:path*",
    "/books/:path*",
    "/approvals/:path*",
    "/customers/:path*",
    "/parties/:path*",
    "/outbox/:path*",
    "/portal/:path*",
    "/income-expense/:path*",
    "/income/:path*",
    "/expenses/:path*",
    "/stock/:path*",
    "/ai-usage/:path*",
    "/recurring/:path*",
    "/receipts/:path*",
    "/gst-returns/:path*",
    "/income-tax/:path*",
    "/support/:path*",
    "/control-panel/:path*",
    "/login",
    "/register",
    "/set-password",
    "/forgot",
  ],
};