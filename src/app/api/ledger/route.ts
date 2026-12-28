import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { fieldError } from "@/lib/validators";
import { clientScope, viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth } from "@/server/http";
import {
  findAccount,
  ledgerBalanceSheet,
  ledgerHealth,
  ledgerPartyBalances,
  ledgerProfitAndLoss,
  ledgerStatement,
  ledgerTrialBalance,
} from "@/server/ledger/reports";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const schema = z.object({
  clientId: z.string().min(1),
  report: z.enum(["trial_balance", "profit_loss", "balance_sheet", "parties", "statement", "health"]),
  from: date,
  to: date,
  account: z.string().trim().max(120).optional(),
});

/** Ledger reports for one client's books. Amounts are whole paise; a debit balance is positive. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const { clientId, report, from, to, account } = parsed.data;
    const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(auth.ctx.workspace.id, viewerFrom(auth.ctx)) }, select: { id: true } });
    if (!client) {
      return jsonError("Client not found.", 404);
    }
    switch (report) {
      case "trial_balance":
        return NextResponse.json(await ledgerTrialBalance(client.id, to));
      case "profit_loss":
        return NextResponse.json(await ledgerProfitAndLoss(client.id, { from, to }));
      case "balance_sheet":
        return NextResponse.json(await ledgerBalanceSheet(client.id, to));
      case "parties":
        return NextResponse.json({ parties: await ledgerPartyBalances(client.id, to) });
      case "health":
        return NextResponse.json(await ledgerHealth(client.id));
      case "statement": {
        const found = account ? await findAccount(client.id, account) : null;
        if (!found) {
          return jsonError("Ledger not found.", 404);
        }
        return NextResponse.json(await ledgerStatement(client.id, found.id, { from, to }));
      }
    }
  });
}
