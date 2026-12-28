import { NextRequest, NextResponse } from "next/server";

import { decideEasyTallyRequest } from "@/lib/security/easy-tally-policy";
import { getAuthContext } from "@/server/auth";

const UPSTREAM = (process.env.EASY_TALLY_API_URL ?? "http://127.0.0.1:47371").replace(/\/$/, "");

async function forward(request: NextRequest, segments: string[]) {
  const auth = await getAuthContext();
  const decision = decideEasyTallyRequest(auth?.role ?? null, segments);
  if (!auth || !decision.allowed) {
    const status = decision.allowed ? 401 : decision.status;
    const error = decision.allowed ? "Sign in required." : decision.error;
    return NextResponse.json({ error }, { status });
  }
  const target = `${UPSTREAM}/api/${decision.path}${request.nextUrl.search}`;
  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  headers.set("X-Practiq-Workspace-Slug", auth.workspace.slug);

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    cache: "no-store",
  });

  const responseHeaders = new Headers();
  const upstreamType = upstream.headers.get("content-type");
  if (upstreamType) responseHeaders.set("content-type", upstreamType);

  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

type Params = { params: Promise<{ path?: string[] }> };

export async function GET(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}

export async function POST(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}

export async function PUT(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}

export async function OPTIONS(request: NextRequest, { params }: Params) {
  const { path = [] } = await params;
  return forward(request, path);
}