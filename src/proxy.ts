import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { SESSION_COOKIE } from "@/lib/session";

const PROTECTED = ["/dashboard", "/inbox", "/clients", "/settings", "/tally", "/statements", "/registers", "/whatsapp", "/books", "/approvals", "/customers", "/parties", "/outbox", "/portal", "/income-expense", "/income", "/expenses", "/stock", "/ai-usage"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  if (pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = hasSession ? "/dashboard" : "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  const isProtected = PROTECTED.some((path) => pathname === path || pathname.startsWith(`${path}/`));
  if (isProtected && !hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  if ((pathname === "/login" || pathname === "/register") && hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/dashboard/:path*", "/inbox/:path*", "/clients/:path*", "/settings/:path*", "/tally/:path*", "/statements/:path*", "/registers/:path*", "/whatsapp/:path*", "/books/:path*", "/approvals/:path*", "/customers/:path*", "/parties/:path*", "/outbox/:path*", "/portal/:path*", "/income-expense/:path*", "/income/:path*", "/expenses/:path*", "/stock/:path*", "/ai-usage/:path*", "/login", "/register", "/set-password", "/forgot"],
};
