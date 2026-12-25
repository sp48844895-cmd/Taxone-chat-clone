#!/usr/bin/env node
/**
 * One-shot: import every workspace's Postgres vouchers/clients into Easy Tally JSON.
 * Run on the server from /var/www/taxone after deploy:
 *   node scripts/run-billing-sync-all.mjs
 */
import { PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const prisma = new PrismaClient();
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(rootDir, "..");

async function main() {
  const { syncWorkspaceToEasyTally } = await import(
    path.join(appRoot, "src/server/billing-sync.ts").replace(/\\/g, "/")
  ).catch(() => null);

  if (!syncWorkspaceToEasyTally) {
    console.error("Run from dev tree with tsx, or call POST /api/billing/sync while signed in.");
    process.exit(1);
  }

  const workspaces = await prisma.workspace.findMany({ select: { id: true, slug: true } });
  for (const w of workspaces) {
    const result = await syncWorkspaceToEasyTally(w.id, w.slug, { force: false });
    console.log(w.slug, result);
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    prisma.$disconnect();
    process.exit(1);
  });