/**
 * Database-backed tests run only against a database whose name contains
 * "test". They are skipped when TEST_DATABASE_URL is not set, so `npm test`
 * on a laptop without one stays green and never touches real books.
 */
const url = process.env.TEST_DATABASE_URL ?? "";

export const hasTestDb = /^postgres(ql)?:\/\/.+\/[^/?]*test[^/?]*(\?.*)?$/i.test(url);

if (hasTestDb) {
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
  process.env.SESSION_SECRET ||= "test-only-session-secret-0123456789";
}

export async function freshClient(label: string) {
  const { prisma } = await import("../../src/lib/db");
  const stamp = label + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const workspace = await prisma.workspace.create({ data: { name: "Test " + stamp, slug: "t-" + stamp, businessState: "Maharashtra" } });
  const client = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Books " + stamp, phone: "9199" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0") } });
  return { prisma, workspace, client };
}

export async function removeWorkspace(workspaceId: string) {
  const { prisma } = await import("../../src/lib/db");
  // Entry lines and accounts hold RESTRICT links, so clear them before the cascade.
  const clients = await prisma.client.findMany({ where: { workspaceId }, select: { id: true } });
  const ids = clients.map((client) => client.id);
  await prisma.entryLine.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.account.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.accountGroup.deleteMany({ where: { clientId: { in: ids }, parentId: { not: null } } });
  await prisma.accountGroup.deleteMany({ where: { clientId: { in: ids } } });
  await prisma.workspace.delete({ where: { id: workspaceId } });
}
