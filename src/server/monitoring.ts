import * as Sentry from "@sentry/node";

let initialized = false;

export function isSentryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SENTRY_DSN?.trim());
}

export function initMonitoring(env: Record<string, string | undefined> = process.env): boolean {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return false;
  if (initialized) return true;
  Sentry.init({
    dsn,
    environment: env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV || "production",
    tracesSampleRate: Number(env.SENTRY_TRACES_SAMPLE_RATE ?? "0.1") || 0.1,
  });
  initialized = true;
  return true;
}

export type ErrorTags = {
  workspaceId?: string;
  wamid?: string;
  stage?: string;
  model?: string;
  tier?: string;
};

/**
 * Captures unhandled server/webhook/AI/DB errors to Sentry when SENTRY_DSN is configured.
 * Zero-overhead no-op when unset. Never attaches raw message text, phone numbers, or secrets.
 */
export function captureServerError(error: unknown, tags: ErrorTags = {}): void {
  if (!isSentryEnabled()) return;
  initMonitoring();
  Sentry.withScope((scope) => {
    if (tags.workspaceId) scope.setTag("workspaceId", tags.workspaceId);
    if (tags.wamid) scope.setTag("wamid", tags.wamid);
    if (tags.stage) scope.setTag("stage", tags.stage);
    if (tags.model) scope.setTag("model", tags.model);
    if (tags.tier) scope.setTag("tier", tags.tier);
    scope.setContext("meta", {
      stage: tags.stage ?? "unknown",
      model: tags.model ?? null,
      tier: tags.tier ?? null,
    });
    Sentry.captureException(error instanceof Error ? error : new Error(String(error)));
  });
}
