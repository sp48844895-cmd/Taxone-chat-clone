/**
 * Phase 2 — tasks created from a chat message.
 *
 * TODO: Add Task, assignee, due date, and a link back to messageId.
 * The inbox should let a staff member turn "please file GSTR-1" into a
 * task without a separate project tool. GST filing and reconciliation
 * tasks belong here, not in the Phase 1 schema.
 */

export type ChatTask = {
  workspaceId: string;
  clientId: string;
  messageId: string;
  title: string;
  assigneeId: string;
  dueOn: string | null;
};

export function createTaskFromMessage(input: ChatTask): Promise<{ id: string }> {
  void input;
  return Promise.reject(
    new Error("Tasks from chat are not in Phase 1. See src/lib/phase2/tasks.ts."),
  );
}
