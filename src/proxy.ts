import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { SESSION_COOKIE } from "@/lib/session";

const PROTECTED = ["/inbox", "/clients", "/settings", "/tally", "/statements", "/registers", "/whatsapp", "/books", "/approvals", "/customers", "/parties", "/outbox", "/portal"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  if (pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = hasSession ? "/inbox" : "/login";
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
    url.pathname = "/inbox";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/inbox/:path*", "/clients/:path*", "/settings/:path*", "/tally/:path*", "/statements/:path*", "/registers/:path*", "/whatsapp/:path*", "/books/:path*", "/approvals/:path*", "/customers/:path*", "/parties/:path*", "/outbox/:path*", "/portal/:path*", "/login", "/register", "/set-password", "/forgot"],
};
