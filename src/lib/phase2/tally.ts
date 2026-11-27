/**
 * Tally sync now lives in the desktop connector and the server job queue.
 * `connector/` talks to Tally's XML API. `src/server/tally.ts` stores jobs.
 */

export type TallyPush = {
  workspaceId: string;
  clientId: string;
  companyName: string;
};

export function tallyConnectorEntry(): string {
  return "connector/index.mjs";
}
