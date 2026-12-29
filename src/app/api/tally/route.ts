import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth } from "@/server/http";
import { queueUndo } from "@/server/autopost";
import { queuePullNow } from "@/server/tally-pull";
import { enqueueTallyJob, importVoucherRows, linkCompany, pushVouchers, tallySnapshot } from "@/server/tally";

const linkSchema = z.object({
  action: z.literal("link"),
  clientId: z.string().min(1),
  companyName: z.string().trim().min(1).max(200),
});

const enqueueSchema = z.object({
  action: z.literal("enqueue"),
  clientId: z.string().min(1),
  job: z.enum(["LIST_COMPANIES", "FETCH_LEDGERS"]),
});

const importSchema = z.object({
  action: z.literal("import"),
  clientId: z.string().min(1),
  csv: z.string().min(1).max(20000),
});

const pushSchema = z.object({
  action: z.literal("push"),
  clientId: z.string().min(1),
  voucherIds: z.array(z.string().min(1)).min(1).max(100),
});

const undoSchema = z.object({
  action: z.literal("undo"),
  clientId: z.string().min(1),
  auditId: z.string().min(1),
});

const pullSchema = z.object({
  action: z.literal("pull"),
  clientId: z.string().min(1),
});

const actionSchema = z.discriminatedUnion("action", [linkSchema, enqueueSchema, importSchema, pushSchema, undoSchema, pullSchema]);

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const clientId = new URL(request.url).searchParams.get("clientId");
    const snapshot = await tallySnapshot(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx));
    return NextResponse.json(snapshot);
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const viewer = viewerFrom(auth.ctx);
    const workspaceId = auth.ctx.workspace.id;
    const body = parsed.data;
    if (body.action === "link") {
      await linkCompany(workspaceId, body.clientId, body.companyName, viewer);
    } else if (body.action === "enqueue") {
      await enqueueTallyJob(workspaceId, body.clientId, body.job, viewer);
    } else if (body.action === "import") {
      await importVoucherRows(workspaceId, body.clientId, body.csv, viewer);
    } else if (body.action === "push") {
      await pushVouchers(workspaceId, body.clientId, body.voucherIds, viewer);
    } else if (body.action === "undo") {
      await queueUndo(workspaceId, body.auditId, viewer);
    } else if (body.action === "pull") {
      await queuePullNow(workspaceId, body.clientId, viewer);
    } else {
      const unreachable: never = body;
      return unreachable;
    }
    return NextResponse.json(await tallySnapshot(workspaceId, body.clientId, viewer));
  });
}
