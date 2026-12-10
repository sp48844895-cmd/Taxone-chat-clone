"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { api } from "./api";

type Settings = {
  mode: "mock" | "live";
  phoneNumberId: string;
  businessAccountId: string;
  appId: string;
  displayNumber: string;
  verifyToken: string;
  accessTokenSet: boolean;
  appSecretSet: boolean;
  source: string;
  webhookPath: string;
};

export function WhatsappSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [testTo, setTestTo] = useState("15556295695");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<Settings>("/api/whatsapp/settings")
        .then(setSettings)
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load WhatsApp settings."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (error) {
    return <p className="p-6 text-sm text-destructive">{error}</p>;
  }
  if (!settings) {
    return <p className="p-6 text-sm text-muted-foreground">Loading WhatsApp settings…</p>;
  }

  function update(patch: Partial<Settings>) {
    setSettings((current) => current ? { ...current, ...patch } : current);
  }

  async function save() {
    setPending(true);
    try {
      const next = await api<Settings>("/api/whatsapp/settings", {
        method: "POST",
        body: JSON.stringify({
          action: "save",
          mode: settings?.mode,
          phoneNumberId: settings?.phoneNumberId,
          businessAccountId: settings?.businessAccountId,
          appId: settings?.appId,
          displayNumber: settings?.displayNumber,
          verifyToken: settings?.verifyToken,
          accessToken,
          appSecret,
        }),
      });
      setSettings(next);
      setAccessToken("");
      setAppSecret("");
      toast.success("WhatsApp settings saved.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not save settings.");
    } finally {
      setPending(false);
    }
  }

  async function sendTest() {
    setPending(true);
    try {
      const result = await api<{ status: string }>("/api/whatsapp/settings", {
        method: "POST",
        body: JSON.stringify({ action: "test", to: testTo }),
      });
      toast.success(`Test message ${result.status.toLowerCase()}.`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Test message failed.");
    } finally {
      setPending(false);
    }
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="mx-auto grid max-w-2xl gap-4 px-4 py-6">
      <div>
        <h1 className="font-display text-3xl">WhatsApp settings</h1>
        <p className="text-sm text-muted-foreground">
          Values saved here override the environment. The access token is stored encrypted and is never shown again.
        </p>
      </div>
      <label className="grid gap-1 text-sm">
        Mode
        <select className="h-9 rounded-lg border bg-background px-2" value={settings.mode} onChange={(event) => update({ mode: event.target.value === "live" ? "live" : "mock" })}>
          <option value="mock">Mock</option>
          <option value="live">Live Cloud API</option>
        </select>
      </label>
      <Field label="Phone number ID" value={settings.phoneNumberId} onChange={(phoneNumberId) => update({ phoneNumberId })} />
      <Field label="WhatsApp business account ID" value={settings.businessAccountId} onChange={(businessAccountId) => update({ businessAccountId })} />
      <Field label="Meta app ID" value={settings.appId} onChange={(appId) => update({ appId })} />
      <Field label="Display number" value={settings.displayNumber} onChange={(displayNumber) => update({ displayNumber })} />
      <Field label="Verify token" value={settings.verifyToken} onChange={(verifyToken) => update({ verifyToken })} />
      <label className="grid gap-1 text-sm">
        <Label>Access token {settings.accessTokenSet ? "(saved)" : ""}</Label>
        <Input type="password" autoComplete="off" value={accessToken} placeholder={settings.accessTokenSet ? "Leave blank to keep the saved token" : "Paste the token"} onChange={(event) => setAccessToken(event.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        <Label>App secret {settings.appSecretSet ? "(saved)" : "(optional)"}</Label>
        <Input type="password" autoComplete="off" value={appSecret} placeholder={settings.appSecretSet ? "Leave blank to keep the saved secret" : "Used to check X-Hub-Signature-256"} onChange={(event) => setAppSecret(event.target.value)} />
      </label>
      <p className="text-xs text-muted-foreground">Webhook {origin}{settings.webhookPath}. Source {settings.source}.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={() => void save()}>Save</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          Send test message to
          <Input value={testTo} onChange={(event) => setTestTo(event.target.value)} />
        </label>
        <Button variant="outline" disabled={pending} onClick={() => void sendTest()}>Send test message</Button>
      </div>
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <Input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}
