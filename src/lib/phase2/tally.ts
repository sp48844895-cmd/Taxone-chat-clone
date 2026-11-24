/**
 * Phase 3 — Tally connector.
 *
 * TODO: After a reviewed mapping, push vouchers through a Tally HTTP/XML
 * listener running on the firm's machine. Practiq should queue the push
 * and store Tally's voucher id. There is no desktop agent in Phase 1.
 */

export type TallyPush = {
  workspaceId: string;
  clientId: string;
  messageId: string;
  companyName: string;
};

export function pushVouchersToTally(input: TallyPush): Promise<{ voucherIds: string[] }> {
  void input;
  return Promise.reject(
    new Error("The Tally connector is not in Phase 1. See src/lib/phase2/tally.ts."),
  );
}
