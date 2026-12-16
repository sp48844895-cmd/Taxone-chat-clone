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
  voucherTypeFor,
} from "./tally.mjs";
import { pullBooks } from "./pull.mjs";
import { findVoucher } from "./tally-read.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));

function envFileName() {
  // CONNECTOR_ENV picks another settings file, e.g. CONNECTOR_ENV=connector.prod.env, so one folder can hold local and server settings.
  const flag = process.argv.indexOf("--env");
  if (flag > 0 && process.argv[flag + 1]) return process.argv[flag + 1];
  return process.env.CONNECTOR_ENV?.trim() || "connector.env";
}

async function loadEnvFile() {
  try {
    const file = envFileName();
    const text = await readFile(path.isAbsolute(file) ? file : path.join(root, file), "utf8");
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
  const headers = { authorization: `Bearer ${token}` };
  if (process.env.TALLY_READ_ONLY === "1") {
    // Ask Taxone for read jobs only, so push and undo jobs stay queued and untouched.
    headers["x-connector-read-only"] = "1";
  }
  const response = await fetch(`${baseUrl}/api/connector/poll`, {
    method: "POST",
    headers,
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

async function sendImport(baseUrl, token, jobId, kind, body) {
  const response = await fetch(`${baseUrl}/api/connector/import`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ jobId, kind, ...body }),
  });
  if (!response.ok) {
    const reply = await response.json().catch(() => ({}));
    throw new Error(reply.error || `Taxone rejected the ${kind} batch (${response.status}).`);
  }
}

function noteCreated(created, result, item) {
  if (result.created > 0) {
    created.push(item);
  }
}

export async function runJob(tallyUrl, job, context = {}) {
  if (job.type === "PULL_BOOKS") {
    const send = context.send ?? (() => {
      throw new Error("No Taxone connection for the pull.");
    });
    return pullBooks(tallyUrl, job.payload, (kind, body) => send(kind, body), context.log ?? (() => {}));
  }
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
        // Tally does not refuse a second voucher with the same number, so look first: a retried job must not post twice.
        const typeName = voucherTypeFor(voucher.kind);
        const existing = typeName && voucher.number && voucher.date
          ? await findVoucher(tallyUrl, companyName, { date: voucher.date, number: voucher.number, typeName })
          : null;
        if (existing) {
          vouchers.push({ id: voucher.id, ok: true, tallyVoucherId: existing.masterId || null, error: null, duplicate: true });
          continue;
        }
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

function stamp() {
  return new Date().toLocaleString("en-IN", { hour12: false });
}

function log(message) {
  console.log(`[${stamp()}] ${message}`);
}

function logError(message) {
  console.error(`[${stamp()}] ${message}`);
}

async function loop() {
  await loadEnvFile();
  const baseUrl = required("PRACTIQ_URL");
  const token = required("PRACTIQ_TOKEN");
  const tallyUrl = process.env.TALLY_URL?.trim() || "http://127.0.0.1:9000";
  log(`Taxone connector polling ${baseUrl}`);
  log(`Tally XML endpoint ${tallyUrl}`);
  log("Taxone queues a Tally pull every few minutes; pushes run as soon as they are queued.");
  if (process.env.TALLY_READ_ONLY === "1") {
    log(`Settings file ${envFileName()}`);
    log("Read-only mode: only pull, company list and ledger list jobs are taken. Push and undo jobs stay queued, and nothing is written to Tally.");
  }
  let failures = 0;
  for (;;) {
    try {
      const job = await poll(baseUrl, token);
      failures = 0;
      if (!job) {
        await delay(3000);
        continue;
      }
      log(`Job ${job.id} ${job.type}${job.payload?.companyName ? ` (${job.payload.companyName})` : ""}`);
      try {
        const result = await runJob(tallyUrl, job, {
          send: (kind, body) => sendImport(baseUrl, token, job.id, kind, body),
          log,
        });
        await finish(baseUrl, token, job.id, { ok: true, result });
        log(`Job ${job.id} finished`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "The Tally job failed.";
        logError(`Job ${job.id} failed: ${message}`);
        await finish(baseUrl, token, job.id, { ok: false, error: message.slice(0, 1900) }).catch((reportError) => {
          logError(reportError instanceof Error ? reportError.message : String(reportError));
        });
      }
    } catch (error) {
      failures += 1;
      logError(`Taxone poll failed: ${error instanceof Error ? error.message : error}`);
      await delay(Math.min(60000, 5000 * failures));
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
