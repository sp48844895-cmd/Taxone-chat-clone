import "server-only";

import { aiUsageContext, withAiUsageContext } from "@/lib/ai-usage/record";
import "@/server/ai-usage-store";

import {
  batchPreview,
  entryProblem,
  entryToDraft,
  MAX_MEDIA_BYTES,
  parseSheet,
  readDocumentWithAi,
  singleFacts,
  type DocEntry,
} from "@/lib/desk/doc-extract";
import { emptyDraft } from "@/lib/desk/fields";
import { defaultMode, totals } from "@/lib/desk/nlu";
import { aiEnabled, aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { matchParty } from "@/lib/desk/party-match";
import { prisma } from "@/lib/db";
import { downloadMedia } from "@/lib/whatsapp/media";
import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { botReply } from "@/server/bot-reply";
import { postIntake } from "@/server/desk-flow";
import { startDraftEntry } from "@/server/customer-flow";
import { startMoneyFromDocument } from "@/server/money";

export type InboundFile = { kind: "image" | "document"; id: string; mime: string | null; filename: string | null; caption: string };

type Batch = { v: 3; batch: true; entries: DocEntry[]; source: string };

const INTAKE_MS = 2 * 60 * 60 * 1000;
const CONFIRM = /^\s*(haan|han|ha|haa|yes|y|ok|okay|ji|ji haan|confirm|kar do|karo|save|save kar do|theek hai|thik hai|done|sahi hai|sahi)\s*[.!]*\s*$/i;
const CANCEL = /^\s*(cancel|nahi|nahin|nhi|no|n|ruko|stop|mat karo|rehne do|chhod do|chod do)\s*[.!]*\s*$/i;

const CANT_READ = [
  "Maaf kijiye, is file se entry samajh nahi aayi, kuch save nahi kiya.",
  "Saaf photo / PDF bhejiye (poora bill dikhe), ya Excel me Date, Party, Amount columns ke saath. Ya seedha likh dijiye, jaise: Ayush Enterprises se 1 lac aaya +18% GST.",
].join("\n");

export function isBatchIntake(parsed: unknown): parsed is Batch {
  return Boolean(parsed && typeof parsed === "object" && (parsed as { batch?: unknown }).batch === true);
}

function fileType(file: InboundFile): "image" | "pdf" | "sheet" | "other" {
  const name = (file.filename ?? "").toLowerCase();
  const mime = (file.mime ?? "").toLowerCase();
  if (/\.(xlsx|xls|csv)$/.test(name) || /spreadsheet|ms-excel|text\/csv/.test(mime)) return "sheet";
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.kind === "image" || /^image\/(jpeg|png|webp|gif)/.test(mime)) return "image";
  return "other";
}

/** Whether a file is a bank statement the older statement flow should keep. */
export function looksLikeStatement(filename: string | null): boolean {
  return Boolean(filename && /statement|passbook/i.test(filename));
}

type Target = { id: string; workspaceId: string; phone: string; name: string; gstin: string | null };

export async function handleCustomerMedia(
  workspaceId: string,
  clientId: string,
  file: InboundFile,
  options: { fetchImpl?: FetchLike; now?: Date } = {},
): Promise<void> {
  if (!aiUsageContext()) return withAiUsageContext({ workspaceId, clientId }, () => handleCustomerMedia(workspaceId, clientId, file, options));
  const client = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!client) return;
  const now = options.now ?? new Date();
  const type = fileType(file);
  if (type === "other") {
    await botReply(client, "Ye file type main padh nahi sakta. Bill ki photo, PDF ya Excel/CSV bhejiye.", false);
    return;
  }
  const media = await downloadMedia(file.id);
  if (!media) {
    await botReply(client, "File download nahi ho payi. Ek baar dobara bhej dijiye.", false);
    return;
  }
  if (media.bytes.length > MAX_MEDIA_BYTES || (type === "image" && media.bytes.length > 5 * 1024 * 1024)) {
    await botReply(client, "File bahut badi hai (photo 5 MB, baaki 10 MB tak). Chhoti photo ya PDF bhejiye.", false);
    return;
  }
  const settings = aiSettingsFromEnv();
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const ai = { ownName: client.name, ownGstin: client.gstin ?? "", hint: file.caption, now };

  if (type === "sheet") {
    const sheet = parseSheet(media.bytes, file.filename ?? "", file.caption);
    if (sheet.recognized && sheet.needsKind && sheet.entries.length === 0) {
      await botReply(client, "Excel me type ka column nahi mila. Dobara bhejiye aur caption me likhiye: sale, purchase ya expense (ya sheet me Type column rakhiye).", false);
      return;
    }
    let entries = sheet.entries;
    let skipped = sheet.skipped;
    if (!sheet.recognized && aiEnabled(settings) && sheet.csv) {
      const read = await readDocumentWithAi(settings, fetchImpl, { sheetText: sheet.csv, ...ai });
      entries = read.entries.filter((entry) => !entryProblem(entry));
      skipped = read.entries.filter((entry) => entryProblem(entry)).map((entry, index) => ({ row: index + 1, reason: entryProblem(entry) }));
    }
    if (entries.length === 0) {
      await botReply(client, CANT_READ + (skipped.length ? "\n(" + skipped.length + " rows me party / amount / type nahi mila.)" : ""), false);
      return;
    }
    await offerEntries(client, entries, skipped, "Excel", file, now);
    return;
  }

  if (!aiEnabled(settings)) {
    await botReply(client, "Photo / PDF padhne ki suvidha abhi on nahi hai. Entry seedha likh dijiye, ya Excel/CSV bhejiye.", false);
    return;
  }
  const mime = type === "pdf" ? "application/pdf" : normalizeImageMime(media.mime);
  if (!mime) {
    await botReply(client, "Ye photo format samajh nahi aaya. JPG ya PNG photo bhejiye.", false);
    return;
  }
  const read = await readDocumentWithAi(settings, fetchImpl, {
    doc: { type: type === "pdf" ? "document" : "image", media_type: mime, data: media.bytes.toString("base64") },
    ...ai,
  });
  if (read.error) console.warn("[media] model read failed:", read.error);
  if (!read.readable || read.entries.length === 0) {
    await botReply(client, read.problem === "ai_failed" ? "File padhne me abhi dikkat aa rahi hai, thodi der baad dobara bhejiye." : CANT_READ, false);
    return;
  }
  const entries = read.entries.filter((entry) => entry.kind !== "");
  const moneyType = moneyTypeFor(entries.length ? entries : read.entries, file.caption);
  if (moneyType && read.entries.length === 1) {
    const entry = read.entries[0]!;
    const started = await startMoneyFromDocument(
      client,
      { party: entry.party, date: entry.date, total: entry.total, mode: entry.mode, items: entry.items, invoiceNo: entry.invoiceNo },
      { filename: file.filename, caption: file.caption, mime, bytes: media.bytes, source: type === "pdf" ? "PDF" : "Photo" },
      moneyType,
      now,
    );
    if (started) return;
  }
  await offerEntries(client, entries.length ? entries : read.entries, [], type === "pdf" ? "PDF" : "Photo", file, now);
}

/** A single bill goes to the income / expense book when it is an expense bill or the caption says so. */
export function moneyTypeFor(entries: DocEntry[], caption: string): "INCOME" | "EXPENSE" | null {
  const text = caption.toLowerCase();
  if (/\b(income|aamdani|amdani|kamai)\b/.test(text)) return "INCOME";
  if (/\b(expense|expenses|kharcha|kharch|kharche|exp)\b/.test(text)) return "EXPENSE";
  if (/\b(sale|purchase|kharid|invoice)\b/.test(text)) return null;
  return entries.length === 1 && entries[0]!.kind === "expense" ? "EXPENSE" : null;
}

function normalizeImageMime(mime: string | null): string {
  const value = (mime ?? "").toLowerCase().split(";")[0]!.trim();
  if (value === "image/jpg") return "image/jpeg";
  return ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(value) ? value : "image/jpeg";
}

async function offerEntries(client: Target, entries: DocEntry[], skipped: { row: number; reason: string }[], source: string, file: InboundFile, now: Date) {
  if (entries.length === 1) {
    const entry = entries[0]!;
    // A single document goes through the normal entry flow: anything missing is asked, then haan to save.
    await startDraftEntry(client.workspaceId, client.id, entryToDraft(entry, file.caption || file.filename || source, now), singleFacts(entry, source));
    return;
  }
  const usable = entries.filter((entry) => !entryProblem(entry));
  const bad = entries.filter((entry) => entryProblem(entry)).map((entry, index) => ({ row: index + 1, reason: entryProblem(entry) }));
  const allSkipped = [...skipped, ...bad];
  if (usable.length === 0) {
    await botReply(client, CANT_READ, false);
    return;
  }
  await prisma.intake.updateMany({ where: { clientId: client.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
  const parsed: Batch = { v: 3, batch: true, entries: usable, source };
  await prisma.intake.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      raw: (file.filename || file.caption || source).slice(0, 200),
      parsed: JSON.parse(JSON.stringify(parsed)),
      status: "CONFIRM",
      expiresAt: new Date(Date.now() + INTAKE_MS),
    },
  });
  await botReply(client, batchPreview(usable, allSkipped, source), false);
}

/** haan / cancel for a waiting batch of entries. Anything else is not guessed at. */
export async function handleBatchText(client: Target, intake: { id: string; parsed: unknown }, body: string): Promise<void> {
  const batch = intake.parsed as Batch;
  if (CANCEL.test(body) || isNegativeCancel(body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, " + batch.entries.length + " entries me se kuch save nahi kiya.", false);
    return;
  }
  if (CONFIRM.test(body) || isAffirmativeConfirm(body)) {
    const claimed = await prisma.intake.updateMany({ where: { id: intake.id, status: "CONFIRM" }, data: { status: "POSTED" } });
    if (claimed.count === 0) return;
    const result = await saveBatch(client, batch.entries);
    await botReply(client, result, false);
    return;
  }
  await botReply(client, "Abhi " + batch.entries.length + " entries save hone ka wait kar rahi hain. Save karne ke liye haan, chhodne ke liye cancel likhiye.", false);
}

const KIND_WORD = { sale: "Sale", purchase: "Purchase", expense: "Expense", payment: "Payment", receipt: "Receipt" } as const;

async function saveBatch(client: Target, entries: DocEntry[]): Promise<string> {
  const parties = await prisma.party.findMany({ where: { clientId: client.id }, select: { id: true, name: true, gstin: true, phone: true, email: true } });
  const counts = new Map<string, number>();
  const countOf = async (kind: "SALES" | "PURCHASE" | "PAYMENT" | "RECEIPT") => {
    if (!counts.has(kind)) counts.set(kind, await prisma.voucherDraft.count({ where: { clientId: client.id, kind } }));
    const next = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, next);
    return next;
  };
  const done = new Map<string, { count: number; total: number }>();
  let duplicates = 0;
  let failed = 0;
  const stockNotes: string[] = [];
  for (const entry of entries) {
    try {
      const found = matchParty(parties, { name: entry.party, gstin: entry.gstin, phone: "" });
      const party = found.kind === "existing" ? found.party.name : entry.party;
      const draft = entryToDraft({ ...entry, party }, "Excel / file entry", new Date());
      const t = totals(draft);
      const mode = draft.mode || defaultMode(draft.kind);
      if (draft.kind === "payment" || draft.kind === "receipt") {
        const kind = draft.kind === "payment" ? "PAYMENT" : "RECEIPT";
        const known = parties.find((item) => item.name.toLowerCase() === party.toLowerCase());
        if (!known) {
          const created = await prisma.party.create({ data: { workspaceId: client.workspaceId, clientId: client.id, name: party } });
          parties.push({ id: created.id, name: created.name, gstin: "", phone: "", email: "" });
        }
        const number = (kind === "PAYMENT" ? "PMT-" : "RCT-") + String(await countOf(kind)).padStart(4, "0");
        await prisma.voucherDraft.create({
          data: {
            workspaceId: client.workspaceId,
            clientId: client.id,
            kind,
            voucherDate: draft.date,
            voucherNumber: entry.invoiceNo || number,
            partyLedger: party,
            accountLedger: mode === "Credit" ? "Cash" : mode,
            amount: t.total.toFixed(2),
            taxable: t.total.toFixed(2),
            source: "WHATSAPP",
            status: "DRAFT",
            narration: "Added from a WhatsApp file",
            lines: { create: [{ description: (kind === "PAYMENT" ? "Payment to " : "Receipt from ") + party, amount: t.total.toFixed(2) }] },
          },
        });
      } else {
        const kind = draft.kind === "purchase" ? "PURCHASE" : "SALES";
        const legacy = {
          ...emptyDraft(),
          party,
          gstin: draft.gstin || "UNREGISTERED",
          partyKnown: true,
          date: draft.date,
          amount: t.total.toFixed(2),
          gstRate: String(draft.gstRate ?? 0),
          invoiceNo: draft.invoiceNo || (kind === "PURCHASE" ? "PUR-" : "SAL-") + String(await countOf(kind)).padStart(4, "0"),
          kind,
          payment: mode,
        } as Parameters<typeof postIntake>[2];
        const outcome = await postIntake(client, "", legacy, { taxable: t.taxable.toFixed(2), tax: t.gst.toFixed(2) }, { quiet: true, items: entry.items, stockNotes });
        if (outcome === "duplicate") {
          duplicates += 1;
          continue;
        }
        if (!parties.some((item) => item.name.toLowerCase() === party.toLowerCase())) parties.push({ id: "", name: party, gstin: "", phone: "", email: "" });
      }
      const key = entry.kind || "sale";
      const sum = done.get(key) ?? { count: 0, total: 0 };
      sum.count += 1;
      sum.total += t.total;
      done.set(key, sum);
    } catch (error) {
      failed += 1;
      console.error("[media] batch entry failed:", error instanceof Error ? error.message : error);
    }
  }
  const saved = [...done.values()].reduce((sum, item) => sum + item.count, 0);
  const lines = ["✅ " + saved + (saved === 1 ? " entry" : " entries") + " save ho gayi."];
  for (const [kind, sum] of done) {
    lines.push("• " + (KIND_WORD[kind as keyof typeof KIND_WORD] ?? kind) + ": " + sum.count + (sum.count === 1 ? " entry, ₹" : " entries, ₹") + sum.total.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
  }
  if (duplicates) lines.push(duplicates + " entries pehle se saved thi, dobara nahi daali.");
  if (failed) lines.push(failed + " entries save nahi ho payi, unhe dobara bhej dijiye.");
  lines.push("Books / Parties me dekh sakte ho.");
  if (stockNotes.length) lines.push("", ...stockNotes.slice(0, 10));
  return lines.join("\n");
}
