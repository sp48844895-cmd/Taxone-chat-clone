export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function serviceWindowOpen(lastInboundAt: Date | null, now: number): boolean {
  if (!lastInboundAt) {
    return false;
  }
  return now - lastInboundAt.getTime() <= SERVICE_WINDOW_MS;
}
