import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { APP_PATH, legacyPathRedirect } from "@/lib/app-route";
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

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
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