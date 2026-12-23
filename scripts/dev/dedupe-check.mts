/**
 * Verifies that confirming the same draft twice produces exactly one voucher.
 * Run against a scratch database only:
 *   DATABASE_URL=...taxone_dedupe_test npx tsx scripts/dev/dedupe-check.mts
 */
import { indiaDate, emptyEntryDraft, nextQuestion } from "../../src/lib/desk/nlu";

const dbUrl = process.env.DATABASE_URL ?? "";
if (!/test|eval|dedupe/.test(dbUrl)) {
  throw new Error("Refusing to run: DATABASE_URL must point at a scratch database.");
}

const { prisma } = await import("../../src/lib/db");
const { collectReplies } = await import("../../src/server/bot-reply");
const { handleCustomerText } = await import("../../src/server/customer-flow");

const today = indiaDate(new Date());

async function scenario(
  name: string,
  draftPatch: Record<string, unknown>,
  concurrent = false,
  opts: { periodLockedBefore?: string; expectVouchers?: number } = {},
) {
  const expectVouchers = opts.expectVouchers ?? 1;
  const stamp = Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const ws = await prisma.workspace.create({
    data: { name: "Dedupe " + stamp, slug: "dedupe-" + stamp, periodLockedBefore: opts.periodLockedBefore ?? "" } as never,
  });
  const client = await prisma.client.create({
    data: { workspaceId: ws.id, name: "Test Co", phone: "9199" + Math.floor(Math.random() * 10000000) } as never,
  });

  const draft = { ...emptyEntryDraft("test entry"), date: today, ...draftPatch };
  const pending = nextQuestion(draft as never);
  if (pending) throw new Error(name + ": draft incomplete, would ask for " + pending.field);

  const intake = await prisma.intake.create({
    data: {
      workspaceId: ws.id,
      clientId: client.id,
      raw: "test entry",
      parsed: draft as never,
      status: "CONFIRM",
      missingField: "",
      expiresAt: new Date(Date.now() + 3600_000),
    } as never,
  });

  // Concurrent confirmations are the real race: without a unique dedupeKey both turns read
  // status CONFIRM before either writes, and both post a voucher.
  const [first, second] = concurrent
    ? await Promise.all([
        collectReplies(() => handleCustomerText(ws.id, client.id, "haan", "wamid-" + stamp + "-1")),
        collectReplies(() => handleCustomerText(ws.id, client.id, "haan", "wamid-" + stamp + "-2")),
      ])
    : [
        await collectReplies(() => handleCustomerText(ws.id, client.id, "haan", "wamid-" + stamp + "-1")),
        await collectReplies(() => handleCustomerText(ws.id, client.id, "haan", "wamid-" + stamp + "-2")),
      ];

  const vouchers = await prisma.voucherDraft.count({ where: { clientId: client.id } });
  const intakeAfter = await prisma.intake.findUnique({ where: { id: intake.id }, select: { status: true } });
  // Every committed voucher must carry an audit row: that is what the transaction guarantees.
  const audits = await prisma.accountingAuditLog.count({ where: { clientId: client.id } });

  const ok = vouchers === expectVouchers && audits === expectVouchers;
  console.log(
    (ok ? "PASS  " : "FAIL  ") + name +
    "  vouchers=" + vouchers + "/" + expectVouchers +
    "  audits=" + audits + "/" + expectVouchers +
    "  intake=" + intakeAfter?.status,
  );
  console.log("      reply 1: " + (first.replies.at(-1)?.text ?? "(none)").split("\n")[0].slice(0, 90));
  console.log("      reply 2: " + (second.replies.at(-1)?.text ?? "(none)").split("\n")[0].slice(0, 90));
  return ok;
}

const results = [
  await scenario("receipt  sequential", { kind: "receipt", party: "Rahul", amount: 5000, mode: "Cash" }),
  await scenario("contra   sequential", { kind: "contra", amount: 2000, fromAccount: "Cash", toAccount: "Bank Account", mode: "Cash" }),
  await scenario("receipt  CONCURRENT", { kind: "receipt", party: "Rahul", amount: 5000, mode: "Cash" }, true),
  await scenario("contra   CONCURRENT", { kind: "contra", amount: 2000, fromAccount: "Cash", toAccount: "Bank Account", mode: "Cash" }, true),
  // Caught by the pre-existing write guard.
  await scenario(
    "receipt  PERIOD LOCKED",
    { kind: "receipt", party: "Rahul", amount: 5000, mode: "Cash" },
    false,
    { periodLockedBefore: "2099-01-01", expectVouchers: 0 },
  ),
  // Only the save-time invariant check catches this: the write guard ignores the date format,
  // so before this change a voucher was committed with an impossible date.
  await scenario(
    "receipt  INVALID DATE",
    { kind: "receipt", party: "Rahul", amount: 5000, mode: "Cash", date: "2026-13-45" },
    false,
    { expectVouchers: 0 },
  ),
];

await prisma.$disconnect();
console.log(results.every(Boolean) ? "\nALL PASS" : "\nFAILURES PRESENT");
process.exit(results.every(Boolean) ? 0 : 1);
