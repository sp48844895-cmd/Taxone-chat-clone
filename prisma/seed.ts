import { PrismaClient, type MessageDirection, type MessageStatus, type MessageType } from "@prisma/client";
import bcrypt from "bcryptjs";

import { encryptSecret } from "../src/lib/secrets";

import { parseStatementText } from "../src/lib/bank/parse";
import { HDFC_CSV } from "../src/lib/bank/samples";
import { kindFromAmounts, suggestLedger } from "../src/lib/bank/suggest";

const prisma = new PrismaClient();

const WORKSPACE_SLUG = "sharma-associates";

type SeedMessage = {
  direction: MessageDirection;
  type: MessageType;
  body: string;
  hoursAgo: number;
  author?: "admin" | "staff";
  templateName?: string;
  status: MessageStatus;
  media?: { id: string; mime: string; filename: string; sha256: string };
};

function ago(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

const templates = [
  {
    name: "document_request",
    language: "en",
    category: "UTILITY",
    body: "Hello {{1}}, this is {{2}} from {{3}}. Please share {{4}} for {{5}} on this chat. A PDF or Excel is fine.",
    params: [
      { key: "1", label: "Client name", fill: "client" },
      { key: "2", label: "Your name", fill: "staff" },
      { key: "3", label: "Firm", fill: "workspace" },
      { key: "4", label: "Document", fill: "manual", placeholder: "sales register" },
      { key: "5", label: "Period", fill: "manual", placeholder: "October 2026" },
    ],
  },
  {
    name: "gst_filing_reminder",
    language: "en",
    category: "UTILITY",
    body: "Hello {{1}}, a reminder from {{2}}: GSTR-1 for {{3}} is coming up. Please send the sales register and e-invoice summary so we can file on time.",
    params: [
      { key: "1", label: "Client name", fill: "client" },
      { key: "2", label: "Firm", fill: "workspace" },
      { key: "3", label: "Period", fill: "manual", placeholder: "October 2026" },
    ],
  },
  {
    name: "docs_received",
    language: "en",
    category: "UTILITY",
    body: "Thanks {{1}}. We received your {{2}}. {{3}} will review it and update you here.",
    params: [
      { key: "1", label: "Client name", fill: "client" },
      { key: "2", label: "Document", fill: "manual", placeholder: "bank statement" },
      { key: "3", label: "Reviewer", fill: "staff" },
    ],
  },
  {
    name: "tally_posted_hinglish",
    language: "en",
    category: "UTILITY",
    body: "Aapka bill Tally me add ho gaya.\nInvoice No: {{1}}\nDate: {{2}}\nParty: {{3}}\nAmount: {{4}}\nDetails: {{5}}",
    params: [
      { key: "1", label: "Invoice number", fill: "manual" },
      { key: "2", label: "Date", fill: "manual" },
      { key: "3", label: "Party", fill: "manual" },
      { key: "4", label: "Amount", fill: "manual" },
      { key: "5", label: "Masters, skips, and review", fill: "manual" },
    ],
  },
  {
    name: "tally_posted_english",
    language: "en",
    category: "UTILITY",
    body: "Your bill has been added in Tally.\nInvoice No: {{1}}\nDate: {{2}}\nParty: {{3}}\nAmount: {{4}}\nDetails: {{5}}",
    params: [
      { key: "1", label: "Invoice number", fill: "manual" },
      { key: "2", label: "Date", fill: "manual" },
      { key: "3", label: "Party", fill: "manual" },
      { key: "4", label: "Amount", fill: "manual" },
      { key: "5", label: "Masters, skips, and review", fill: "manual" },
    ],
  },
  {
    name: "tally_posted_hindi",
    language: "hi",
    category: "UTILITY",
    body: "Aapka bill Tally me add ho gaya.\nInvoice No: {{1}}\nDate: {{2}}\nParty: {{3}}\nAmount: {{4}}\nDetails: {{5}}",
    params: [
      { key: "1", label: "Invoice number", fill: "manual" },
      { key: "2", label: "Date", fill: "manual" },
      { key: "3", label: "Party", fill: "manual" },
      { key: "4", label: "Amount", fill: "manual" },
      { key: "5", label: "Masters, skips, and review", fill: "manual" },
    ],
  },
];

async function ensurePlatform(workspaceId: string) {
  const admin = await prisma.user.findUnique({ where: { email: "ananya@sharma-associates.example" } });
  if (admin) {
    await prisma.membership.updateMany({ where: { workspaceId, userId: admin.id }, data: { role: "SUPER_ADMIN" } });
  }
  const secret = process.env.SESSION_SECRET?.trim() || "practiq-public-demo-session-secret";
  const verify = process.env.WHATSAPP_VERIFY_TOKEN?.trim() || "";
  await prisma.whatsappConfig.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      mode: process.env.WHATSAPP_MODE === "live" ? "live" : "mock",
      phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "1544956465360407",
      businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || "1107839908959373",
      appId: process.env.WHATSAPP_APP_ID?.trim() || "1747464203148563",
      displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || "+1 555-629-5695",
      verifyTokenEnc: verify ? encryptSecret(verify, secret) : "",
      accessTokenEnc: "",
      appSecretEnc: "",
    },
    update: {
      phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "1544956465360407",
      businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || "1107839908959373",
      appId: process.env.WHATSAPP_APP_ID?.trim() || "1747464203148563",
      displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER?.trim() || "+1 555-629-5695",
      verifyTokenEnc: verify ? encryptSecret(verify, secret) : undefined,
    },
  });
  const clients = await prisma.client.findMany({ where: { workspaceId } });
  for (const client of clients) {
    await prisma.phoneApproval.upsert({
      where: { workspaceId_phone: { workspaceId, phone: client.phone } },
      create: { workspaceId, phone: client.phone, status: "APPROVED", clientId: client.id },
      update: { status: "APPROVED", clientId: client.id },
    });
  }
}

async function ensureDemoAccess(workspaceId: string) {
  await ensurePlatform(workspaceId);
  for (const template of templates) {
    await prisma.template.upsert({
      where: { workspaceId_name_language: { workspaceId, name: template.name, language: template.language } },
      create: {
        workspaceId,
        name: template.name,
        language: template.language,
        category: template.category,
        body: template.body,
        params: template.params,
        status: "APPROVED",
      },
      update: {
        category: template.category,
        body: template.body,
        params: template.params,
        status: "APPROVED",
      },
    });
  }
  const staff = await prisma.user.findUnique({ where: { email: "rohan@sharma-associates.example" } });
  if (!staff) {
    return;
  }
  const clients = await prisma.client.findMany({
    where: { workspaceId, name: { in: ["Mehta Traders", "Oasis Foods Pvt Ltd", "Kapoor Textiles"] } },
  });
  for (const client of clients) {
    await prisma.clientAssignment.upsert({
      where: { clientId_userId: { clientId: client.id, userId: staff.id } },
      create: { workspaceId, clientId: client.id, userId: staff.id },
      update: {},
    });
  }
  const mehta = clients.find((client) => client.name === "Mehta Traders");
  if (!mehta) {
    return;
  }
  await prisma.tallyLink.upsert({
    where: { clientId: mehta.id },
    create: { workspaceId, clientId: mehta.id, companyName: "Sharma & Associates Books" },
    update: {},
  });
  const kapoor = await prisma.client.findFirst({ where: { workspaceId, name: "Kapoor Textiles" } });
  if (kapoor) {
    const existingStatement = await prisma.bankStatement.count({ where: { clientId: kapoor.id } });
    if (existingStatement === 0) {
      const parsed = parseStatementText(HDFC_CSV, "HDFC-statement-Oct-2026.pdf");
      await prisma.bankStatement.create({
        data: {
          workspaceId,
          clientId: kapoor.id,
          source: "WHATSAPP",
          filename: "HDFC-statement-Oct-2026.pdf",
          bank: parsed.bank,
          scanned: false,
          transactions: {
            create: parsed.transactions.map((txn) => {
              const suggestion = suggestLedger(txn.narration, []);
              return {
                workspaceId,
                clientId: kapoor.id,
                postedOn: txn.postedOn,
                narration: txn.narration,
                debit: txn.debit,
                credit: txn.credit,
                balance: txn.balance,
                suggestedLedger: suggestion.ledger,
                suggestionSource: suggestion.source,
                suggestionNote: suggestion.note,
                ledger: suggestion.ledger,
                voucherKind: kindFromAmounts(txn.debit, txn.credit, txn.narration),
              };
            }),
          },
        },
      });
    }
  }
  const draft = await prisma.voucherDraft.findFirst({ where: { clientId: mehta.id, voucherNumber: "INV-104" } });
  if (!draft) {
    await prisma.voucherDraft.create({
      data: {
        workspaceId,
        clientId: mehta.id,
        kind: "SALES",
        voucherDate: "2026-10-04",
        voucherNumber: "INV-104",
        partyLedger: "Mehta Traders",
        accountLedger: "Sales Accounts",
        amount: "11800.00",
        narration: "Row from the October sales register",
        status: "DRAFT",
      },
    });
  }
}

async function main() {
  // Demo data with public passwords. Never on a live server.
  if (process.env.NODE_ENV === "production" || process.env.ALLOW_DEMO_SEED !== "1") {
    console.log("Seed skipped: demo data only loads locally with ALLOW_DEMO_SEED=1.");
    return;
  }
  const existing = await prisma.workspace.findUnique({ where: { slug: WORKSPACE_SLUG } });
  if (existing) {
    await ensureDemoAccess(existing.id);
    console.log("Existing firm updated: Rohan's assignments and the sample Tally voucher are in place.");
    return;
  }

  const adminHash = await bcrypt.hash("desk-admin", 10);
  const staffHash = await bcrypt.hash("desk-staff", 10);

  const workspace = await prisma.workspace.create({
    data: {
      name: "Sharma & Associates",
      slug: WORKSPACE_SLUG,
      members: {
        create: [
          {
            role: "SUPER_ADMIN",
            user: {
              create: {
                name: "Ananya Shah",
                email: "ananya@sharma-associates.example",
                passwordHash: adminHash,
              },
            },
          },
          {
            role: "STAFF",
            user: {
              create: {
                name: "Rohan Iyer",
                email: "rohan@sharma-associates.example",
                passwordHash: staffHash,
              },
            },
          },
        ],
      },
    },
    include: { members: { include: { user: true } } },
  });

  const admin = workspace.members.find((member) => member.role === "SUPER_ADMIN" || member.role === "ADMIN")?.user;
  const staff = workspace.members.find((member) => member.role === "STAFF")?.user;
  if (!admin || !staff) {
    throw new Error("Seed users were not created.");
  }

  await prisma.template.createMany({
    data: templates.map((template) => ({
      workspaceId: workspace.id,
      name: template.name,
      language: template.language,
      category: template.category,
      body: template.body,
      params: template.params,
      status: "APPROVED",
    })),
  });

  const clients: {
    name: string;
    phone: string;
    gstin: string | null;
    notes: string;
    messages: SeedMessage[];
  }[] = [
    {
      name: "Mehta Traders",
      phone: "919820011223",
      gstin: "27AABCM1234R1ZV",
      notes: "Quarterly GSTR-1. Proprietor Nikhil Mehta. Prefers WhatsApp after 4pm. Credit notes often arrive late.",
      messages: [
        {
          direction: "OUTBOUND",
          type: "TEMPLATE",
          hoursAgo: 50,
          author: "admin",
          templateName: "document_request",
          status: "READ",
          body: "Hello Nikhil, this is Ananya Shah from Sharma & Associates. Please share the sales register for October 2026 on this chat. A PDF or Excel is fine.",
        },
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 30,
          status: "RECEIVED",
          body: "Will send by this evening. The e-invoice sheet is still with the billing person.",
        },
        {
          direction: "OUTBOUND",
          type: "TEXT",
          hoursAgo: 26,
          author: "staff",
          status: "READ",
          body: "Thanks Nikhil. Please include credit notes in the same workbook, on a second sheet.",
        },
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 0.1,
          status: "RECEIVED",
          body: "Sales register is ready. Sending the Excel in a minute.",
        },
      ],
    },
    {
      name: "Oasis Foods Pvt Ltd",
      phone: "919811223344",
      gstin: "07AAACO5566F1Z4",
      notes: "TDS on contractor payments. Finance desk copies finance@oasisfoods.example. Challan 281 each month.",
      messages: [
        {
          direction: "OUTBOUND",
          type: "TEXT",
          hoursAgo: 20,
          author: "staff",
          status: "READ",
          body: "Please share the September TDS challan and the contractor invoice it relates to.",
        },
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 0.4,
          status: "RECEIVED",
          body: "Challan 281 for September is 48,200. I will photograph it after lunch. Is the due date the 7th?",
        },
      ],
    },
    {
      name: "R.K. Jewellers",
      phone: "918800112299",
      gstin: null,
      notes: "Composition dealer. ITR-4. Proprietor Rakesh Kothari. No GSTIN. Ask before requesting purchase bills.",
      messages: [
        {
          direction: "OUTBOUND",
          type: "TEXT",
          hoursAgo: 8,
          author: "admin",
          status: "DELIVERED",
          body: "For the return we need the bank statement and a list of cash sales that are not already in the books.",
        },
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 1.2,
          status: "RECEIVED",
          body: "Do you need the cash book, or only the bank statement?",
        },
      ],
    },
    {
      name: "Kapoor Textiles",
      phone: "919833445566",
      gstin: "24AABCK7781Q1Z9",
      notes: "Purchase register often arrives as a scanned PDF. Bank is HDFC, current account ending 4412.",
      messages: [
        {
          direction: "INBOUND",
          type: "DOCUMENT",
          hoursAgo: 6,
          status: "RECEIVED",
          body: "October statement",
          media: {
            id: "media.mock.kapoor-hdfc",
            mime: "application/pdf",
            filename: "HDFC-statement-Oct-2026.pdf",
            sha256: "9b7c2e4a1d88f03c6e5a0b19d4f27a6c8e1b0d33a4c5e6f708192a3b4c5d6e7f",
          },
        },
        {
          direction: "OUTBOUND",
          type: "TEMPLATE",
          hoursAgo: 3,
          author: "staff",
          templateName: "docs_received",
          status: "DELIVERED",
          body: "Thanks Kapoor Textiles. We received your HDFC bank statement. Rohan Iyer will review it and update you here.",
        },
      ],
    },
    {
      name: "BluePeak Logistics",
      phone: "917700445588",
      gstin: "29AADCB3344H1Z6",
      notes: "High volume e-invoices. 2B mismatches usually come from freight billed in the next month.",
      messages: [
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 40,
          status: "RECEIVED",
          body: "Two October invoices are in our books but missing from 2B. Both are freight to Pune.",
        },
        {
          direction: "OUTBOUND",
          type: "TEMPLATE",
          hoursAgo: 20,
          author: "admin",
          templateName: "gst_filing_reminder",
          status: "DELIVERED",
          body: "Hello BluePeak Logistics, a reminder from Sharma & Associates: GSTR-1 for October 2026 is coming up. Please send the sales register and e-invoice summary so we can file on time.",
        },
      ],
    },
    {
      name: "Saraf & Sons",
      phone: "916600778899",
      gstin: "09AAPCS2211L1Z8",
      notes: "Quiet client. Returns for last year are filed. Waiting on Form 16 from the company.",
      messages: [
        {
          direction: "OUTBOUND",
          type: "TEXT",
          hoursAgo: 24 * 12,
          author: "staff",
          status: "READ",
          body: "Once Form 16 arrives, send a photo here and we will start the individual return.",
        },
        {
          direction: "INBOUND",
          type: "TEXT",
          hoursAgo: 24 * 5,
          status: "RECEIVED",
          body: "Form 16 will come from the company next week. I will forward it on this chat.",
        },
      ],
    },
  ];

  for (const entry of clients) {
    const client = await prisma.client.create({
      data: {
        workspaceId: workspace.id,
        name: entry.name,
        phone: entry.phone,
        gstin: entry.gstin,
        notes: entry.notes,
      },
    });
    const ordered = [...entry.messages].sort((a, b) => b.hoursAgo - a.hoursAgo);
    for (const message of ordered) {
      const authorId = message.author === "admin" ? admin.id : message.author === "staff" ? staff.id : null;
      await prisma.message.create({
        data: {
          workspaceId: workspace.id,
          clientId: client.id,
          direction: message.direction,
          type: message.type,
          body: message.body,
          templateName: message.templateName,
          status: message.status,
          authorId,
          waMessageId: `wamid.seed.${client.phone}.${message.hoursAgo}`,
          mediaId: message.media?.id,
          mediaMime: message.media?.mime,
          mediaFilename: message.media?.filename,
          mediaSha256: message.media?.sha256,
          createdAt: ago(message.hoursAgo),
        },
      });
    }
    const latest = ordered[ordered.length - 1];
    const unreadCount = [...ordered].reverse().findIndex((message) => message.direction === "OUTBOUND");
    const trailingInbound = unreadCount === -1 ? ordered.filter((message) => message.direction === "INBOUND").length : unreadCount;
    await prisma.client.update({
      where: { id: client.id },
      data: {
        lastMessageAt: ago(latest.hoursAgo),
        unreadCount: latest.direction === "INBOUND" ? trailingInbound : 0,
      },
    });
    if (["Mehta Traders", "Oasis Foods Pvt Ltd", "Kapoor Textiles"].includes(entry.name)) {
      await prisma.clientAssignment.create({
        data: { workspaceId: workspace.id, clientId: client.id, userId: staff.id },
      });
    }
    if (entry.name === "Mehta Traders") {
      await prisma.tallyLink.create({
        data: {
          workspaceId: workspace.id,
          clientId: client.id,
          companyName: "Sharma & Associates Books",
        },
      });
      await prisma.voucherDraft.create({
        data: {
          workspaceId: workspace.id,
          clientId: client.id,
          kind: "SALES",
          voucherDate: "2026-10-04",
          voucherNumber: "INV-104",
          partyLedger: "Mehta Traders",
          accountLedger: "Sales Accounts",
          amount: "11800.00",
          narration: "Row from the October sales register",
          status: "DRAFT",
        },
      });
    }
  }

  console.log("Seeded Sharma & Associates.");
  console.log("Admin  ananya@sharma-associates.example  /  desk-admin");
  console.log("Staff  rohan@sharma-associates.example   /  desk-staff");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
