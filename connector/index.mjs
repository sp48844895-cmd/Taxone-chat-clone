import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  deleteMaster,
  ensureCompany,
  ensureLedger,
  ensureStockItem,
  ensureUnit,
  ensureVoucherType,
  fetchCompanies,
  fetchLedgers,
  pushVoucher,
} from "./tally.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));

async function loadEnvFile() {
  try {
    const text = await readFile(path.join(root, "connector.env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
        continue;
      }
      const index = trimmed.indexOf("=");
      const key = trimmed.slice(0, index).trim();
      const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // connector.env is optional when the variables are already in the environment.
  }
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required. Copy connector.env.example to connector.env.`);
  }
  return value.replace(/\/$/, "");
}

async function poll(baseUrl, token) {
  const response = await fetch(`${baseUrl}/api/connector/poll`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Practiq returned ${response.status}.`);
  }
  return body.job ?? null;
}

async function finish(baseUrl, token, jobId, payload) {
  const response = await fetch(`${baseUrl}/api/connector/jobs/${jobId}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Could not report job ${jobId}.`);
  }
}

function noteCreated(created, result, item) {
  if (result.created > 0) {
    created.push(item);
  }
}

export async function runJob(tallyUrl, job) {
  if (job.type === "LIST_COMPANIES") {
    return { companies: await fetchCompanies(tallyUrl) };
  }
  if (job.type === "FETCH_LEDGERS") {
    return { ledgers: await fetchLedgers(tallyUrl, job.payload.companyName) };
  }
  if (job.type === "UNDO") {
    const undone = [];
    for (const item of job.payload.items ?? []) {
      await deleteMaster(tallyUrl, job.payload.companyName, item);
      undone.push(item);
    }
    return { undone };
  }
  if (job.type === "PUSH_VOUCHERS") {
    const created = [];
    const companyName = job.payload.companyName;
    if (job.payload.ensureCompany) {
      const result = await ensureCompany(tallyUrl, companyName);
      noteCreated(created, result, { kind: "COMPANY", name: companyName, undo: { kind: "COMPANY", name: companyName } });
    }
    for (const name of job.payload.voucherTypes ?? []) {
      const result = await ensureVoucherType(tallyUrl, companyName, name);
      noteCreated(created, result, { kind: "VOUCHERTYPE", name, undo: { kind: "VOUCHERTYPE", name } });
    }
    for (const name of job.payload.units ?? []) {
      const result = await ensureUnit(tallyUrl, companyName, name);
      noteCreated(created, result, { kind: "UNIT", name, undo: { kind: "UNIT", name } });
    }
    for (const item of job.payload.stockItems ?? []) {
      const result = await ensureStockItem(tallyUrl, companyName, item);
      noteCreated(created, result, { kind: "STOCKITEM", name: item.name, undo: { kind: "STOCKITEM", name: item.name } });
    }
    for (const ledger of job.payload.ledgersToCreate ?? []) {
      const result = await ensureLedger(tallyUrl, companyName, ledger.name, ledger.parent, ledger);
      noteCreated(created, result, {
        kind: "LEDGER",
        name: ledger.name,
        undo: { kind: "LEDGER", name: ledger.name },
      });
    }
    const vouchers = [];
    for (const voucher of job.payload.vouchers ?? []) {
      try {
        const result = await pushVoucher(tallyUrl, companyName, voucher);
        noteCreated(created, result, {
          kind: "VOUCHER",
          name: voucher.number,
          dedupeKey: voucher.dedupeKey || "",
          undo: { kind: "VOUCHER", name: voucher.number, date: voucher.date },
        });
        vouchers.push({ id: voucher.id, ok: true, tallyVoucherId: result.voucherId || null, error: null, duplicate: result.created === 0 });
      } catch (error) {
        vouchers.push({
          id: voucher.id,
          ok: false,
          tallyVoucherId: null,
          error: error instanceof Error ? error.message : "Tally rejected the voucher.",
        });
      }
    }
    return { vouchers, created };
  }
  throw new Error(`Unknown job type ${job.type}.`);
}

async function loop() {
  await loadEnvFile();
  const baseUrl = required("PRACTIQ_URL");
  const token = required("PRACTIQ_TOKEN");
  const tallyUrl = process.env.TALLY_URL?.trim() || "http://127.0.0.1:9000";
  console.log(`Practiq connector polling ${baseUrl}`);
  console.log(`Tally XML endpoint ${tallyUrl}`);
  for (;;) {
    try {
      const job = await poll(baseUrl, token);
      if (!job) {
        await delay(3000);
        continue;
      }
      console.log(`Job ${job.id} ${job.type}`);
      try {
        const result = await runJob(tallyUrl, job);
        await finish(baseUrl, token, job.id, { ok: true, result });
        console.log(`Job ${job.id} finished`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "The Tally job failed.";
        await finish(baseUrl, token, job.id, { ok: false, error: message });
        console.error(`Job ${job.id} failed: ${message}`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      await delay(5000);
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

if (process.argv[1] && process.argv[1].endsWith("index.mjs")) {
  loop().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
