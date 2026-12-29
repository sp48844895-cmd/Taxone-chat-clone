import test, { after } from "node:test";
import assert from "node:assert/strict";

import { hasTestDb, removeWorkspace } from "./setup";

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];
const realFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = realFetch;
  process.env.AI_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

test("AI use is metered; running out only matters when enforcement is on, and then the rules take over", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma } = await import("../../src/lib/db");
  const { meterAiUsage, grantCredits, setCreditEnforcement, aiGate, creditSummary } = await import("../../src/server/credits");
  const stamp = "cr" + Date.now().toString(36);
  const ownerPhone = "9198" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const workspace = await prisma.workspace.create({ data: { name: "Co " + stamp, slug: "c-" + stamp, customerPhone: ownerPhone } });
  created.push(workspace.id);
  const owner = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Owner", phone: ownerPhone } });

  await grantCredits(workspace.id, 30, "Starter credits", "Platform");
  await meterAiUsage(workspace.id, 0.42, "live-turn");
  await meterAiUsage(workspace.id, 0, "failed-call");
  let summary = await creditSummary(workspace.id);
  assert.deepEqual([summary.balance, summary.usedLast30Days, summary.enforce], [25, 5, false]);

  // Not enforced: an overdrawn business is still served, with no notice.
  await meterAiUsage(workspace.id, 10, "document-read");
  assert.equal((await creditSummary(workspace.id)).balance, -75);
  assert.deepEqual(await aiGate(workspace.id), { allowed: true, notice: "" });

  // Enforced and empty: the AI is not called, the rules answer, and the user is told once.
  await setCreditEnforcement(workspace.id, true);
  process.env.AI_MODE = "live";
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  let modelCalls = 0;
  globalThis.fetch = (async () => {
    modelCalls += 1;
    throw new Error("the model must not be called when credits have run out");
  }) as typeof fetch;
  const { handleCustomerText } = await import("../../src/server/customer-flow");
  const says = (text: string) => handleCustomerText(workspace.id, owner.id, text, "wamid.c." + Math.random().toString(36).slice(2));
  const replies = async () => (await prisma.message.findMany({ where: { clientId: owner.id, direction: "OUTBOUND" }, orderBy: { createdAt: "asc" } })).map((m) => m.body);
  await says("Ramesh Traders se 4000 cash mila");
  await says("payment");
  await says("haan");
  assert.equal(modelCalls, 0);
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: owner.id } }), 1, "the entry was still saved, by the rules: " + (await replies()).slice(-1)[0]);
  assert.equal((await replies()).filter((body) => /AI credits khatam/.test(body)).length, 1, "the notice is sent once, not on every message");

  // Topped up: the AI is allowed again.
  await grantCredits(workspace.id, 500, "Top-up", "Platform");
  summary = await creditSummary(workspace.id);
  assert.equal(summary.balance, 425);
  assert.deepEqual(await aiGate(workspace.id), { allowed: true, notice: "" });
  assert.deepEqual(summary.grants.map((g) => g.credits), [500, 30]);
  await assert.rejects(() => grantCredits(workspace.id, 0, "", "Platform"), /whole number/);
});
