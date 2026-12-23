
import { prisma } from "@/lib/db";
import { collectReplies } from "@/server/bot-reply";
import { handleCustomerText } from "@/server/customer-flow";

const ws = await prisma.workspace.create({ data: { name: "Followup Test", slug: "followup-test-" + Date.now() } as never });
async function convo(label: string, msgs: string[]) {
  const client = await prisma.client.create({ data: { workspaceId: ws.id, name: label, phone: "9199" + Math.floor(Math.random() * 1e8) } as never });
  console.log("=== " + label + " (AI_MODE=" + process.env.AI_MODE + ")");
  for (const m of msgs) {
    const { replies } = await collectReplies(() => handleCustomerText(ws.id, client.id, m));
    const intake = await prisma.intake.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
    const spec = (intake?.parsed as { action?: { spec?: Record<string, unknown> } } | null)?.action?.spec;
    console.log("USER: " + m);
    for (const r of replies) console.log("BOT: " + r.text.replace(/\n/g, " | "));
    if (spec) console.log("DRAFT: " + JSON.stringify({ name: spec.name, unit: spec.unit, rate: spec.salePrice, opening: spec.opening, status: intake?.status }));
  }
}
await convo("fallback-1", ["ak naya stock add karna hai mere ko", "bottles"]);
await convo("fallback-2", ["ak naya stock add karna hai mere ko", "bottle", "bottle mere item ka nam hai"]);
await convo("fallback-3", ["ak naya stock add karna hai mere ko", "bottle mere item ka nam hai"]);
await convo("fallback-4", ["ak naya stock add karna hai mere ko", "water bottle 20 rs 50 pcs"]);
await convo("fallback-5", ["ak naya stock add karna hai mere ko", "nam"]);
await prisma.$disconnect();

