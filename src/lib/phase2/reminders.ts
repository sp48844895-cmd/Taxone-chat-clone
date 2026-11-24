/**
 * Phase 2 — scheduled WhatsApp reminders.
 *
 * TODO: Add a BullMQ queue named `reminders` backed by Redis.
 * A repeatable scheduler inserts ReminderJob rows when a document request
 * or GST deadline is still open. The worker calls deliverTemplate() and
 * writes a Message row attributed to the firm, not to a person.
 * Do not add Redis in Phase 1.
 */

export type ReminderJob = {
  workspaceId: string;
  clientId: string;
  templateName: string;
  language: string;
  parameters: string[];
  runAt: string;
};

export function enqueueReminder(job: ReminderJob): Promise<never> {
  void job;
  return Promise.reject(
    new Error(
      "Scheduled reminders are not in Phase 1. Wire BullMQ and Redis in src/lib/phase2/reminders.ts.",
    ),
  );
}
