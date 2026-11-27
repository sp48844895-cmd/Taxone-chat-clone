import type { RoadmapItem } from "@/lib/phase2/types";

export const ROADMAP: RoadmapItem[] = [
  {
    id: "reminders",
    title: "Scheduled reminders",
    phase: "Phase 2",
    summary:
      "Queue approved WhatsApp templates for GST deadlines and missing documents. The worker is BullMQ on Redis; Phase 1 only keeps the job shape.",
    module: "src/lib/phase2/reminders.ts",
  },
  {
    id: "documents",
    title: "Document storage",
    phase: "Phase 2",
    summary:
      "Incoming media is metadata only. The next step downloads Graph API media and stores the bytes in S3 or Cloudflare R2, linked to the client.",
    module: "src/lib/phase2/documents.ts",
  },
  {
    id: "tasks",
    title: "Tasks from chat",
    phase: "Phase 2",
    summary:
      "Turn a message into a filing task, assign it to a staff member, and track GST or reconciliation work without leaving the thread.",
    module: "src/lib/phase2/tasks.ts",
  },
  {
    id: "excel",
    title: "AI Excel mapping",
    phase: "Phase 3",
    summary:
      "Read sale and purchase workbooks clients send on WhatsApp and suggest ledger mappings before anything is posted.",
    module: "src/lib/phase2/excel-mapping.ts",
  },
  {
    id: "tally",
    title: "Tally connector",
    phase: "Phase 3",
    summary:
      "The desktop connector and voucher review screen are in place. Real Tally still has to be opened on the firm's Windows PC with XML-over-HTTP on port 9000.",
    module: "src/lib/phase2/tally.ts",
  },
];
