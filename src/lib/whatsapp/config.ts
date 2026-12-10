export type WhatsappStored = {
  mode: string;
  phoneNumberId: string;
  businessAccountId: string;
  appId: string;
  displayNumber: string;
  accessToken: string;
  verifyToken: string;
  appSecret: string;
};

export type WhatsappEnv = {
  mode?: string;
  phoneNumberId?: string;
  businessAccountId?: string;
  appId?: string;
  displayNumber?: string;
  accessToken?: string;
  verifyToken?: string;
  appSecret?: string;
};

export type WhatsappRuntime = WhatsappStored & { source: "database" | "env" | "mixed" };

function pick(dbValue: string, envValue: string | undefined): { value: string; fromDb: boolean } {
  const db = dbValue.trim();
  if (db) {
    return { value: db, fromDb: true };
  }
  return { value: (envValue ?? "").trim(), fromDb: false };
}

export function mergeWhatsappConfig(stored: WhatsappStored | null, env: WhatsappEnv): WhatsappRuntime {
  const explicitMode = stored?.mode === "live" || stored?.mode === "mock" ? stored.mode : "";
  const mode = pick(explicitMode, env.mode);
  const phone = pick(stored?.phoneNumberId ?? "", env.phoneNumberId);
  const waba = pick(stored?.businessAccountId ?? "", env.businessAccountId);
  const app = pick(stored?.appId ?? "", env.appId);
  const display = pick(stored?.displayNumber ?? "", env.displayNumber);
  const token = pick(stored?.accessToken ?? "", env.accessToken);
  const verify = pick(stored?.verifyToken ?? "", env.verifyToken);
  const secret = pick(stored?.appSecret ?? "", env.appSecret);
  const flags = [mode, phone, waba, app, display, token, verify, secret];
  const fromDb = flags.filter((item) => item.fromDb).length;
  const source = fromDb === 0 ? "env" : fromDb === flags.length ? "database" : "mixed";
  const resolvedMode = mode.value === "live" ? "live" : "mock";
  return {
    mode: resolvedMode,
    phoneNumberId: phone.value,
    businessAccountId: waba.value,
    appId: app.value,
    displayNumber: display.value,
    accessToken: token.value,
    verifyToken: verify.value,
    appSecret: secret.value,
    source,
  };
}
