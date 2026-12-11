"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { roleLabel } from "@/lib/format";
import { ROADMAP } from "@/lib/phase2/roadmap";
import type { TeamMember, TemplateView } from "@/lib/types";

import { api } from "./api";
import { useSession } from "./shell";

export function SettingsScreen() {
  const session = useSession();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [bank, setBank] = useState({ bankName: "", bankAccount: "", bankIfsc: "", upiId: "" });
  const [bankSaved, setBankSaved] = useState(false);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [connectorLabel, setConnectorLabel] = useState("Office Tally PC");
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [tokens, setTokens] = useState<{ id: string; label: string; lastSeenAt: string | null }[]>([]);
  const [unknownNumbers, setUnknownNumbers] = useState<{ id: string; phone: string; replyStatus: string; createdAt: string }[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      Promise.all([
      api<{ members: TeamMember[] }>("/api/team"),
      api<{ templates: TemplateView[] }>("/api/templates"),
      api<{ bankName: string; bankAccount: string; bankIfsc: string; upiId: string } | null>("/api/settings/invoice").catch(() => null),
    ])
      .then(([team, templatePayload, invoiceBank]) => {
        setMembers(team.members);
        setTemplates(templatePayload.templates);
        if (invoiceBank) setBank(invoiceBank);
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Could not load settings.");
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (session.user.role !== "ADMIN" && session.user.role !== "SUPER_ADMIN") {
      return;
    }
    const timer = window.setTimeout(() => {
      api<{
        tokens: { id: string; label: string; lastSeenAt: string | null }[];
        unregistered: { id: string; phone: string; replyStatus: string; createdAt: string }[];
      }>("/api/connector/token")
        .then((payload) => {
          setTokens(payload.tokens);
          setUnknownNumbers(payload.unregistered);
        })
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [session.user.role]);

  async function addStaff(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      const payload = await api<{ members: TeamMember[] }>("/api/team", {
        method: "POST",
        body: JSON.stringify({ name, email, password }),
      });
      setMembers(payload.members);
      setName("");
      setEmail("");
      setPassword("");
      toast.success("Staff member added. Share the password with them directly.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not add staff.");
    } finally {
      setPending(false);
    }
  }

  const whatsapp = session.whatsapp;
  const checks = [
    ["Token", whatsapp.tokenConfigured],
    ["Phone number ID", Boolean(whatsapp.phoneNumberId)],
    ["Verify token", whatsapp.verifyTokenConfigured],
    ["App secret", whatsapp.appSecretConfigured],
  ] as const;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 md:px-8">
        <div>
          <h1 className="font-display text-3xl">Settings</h1>
          <p className="text-sm text-muted-foreground">
            {session.workspace.name} · you are {roleLabel(session.user.role).toLowerCase()}
          </p>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <Card>
          <CardHeader>
            <CardTitle>WhatsApp Cloud API</CardTitle>
            <CardDescription>
              Official Meta API only. Mock mode never calls Graph and never spends message credit.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{whatsapp.mode === "mock" ? "Mock" : "Live"}</Badge>
              <span className="text-sm text-muted-foreground">Graph {whatsapp.apiVersion}</span>
              {whatsapp.phoneNumberId ? (
                <span className="text-sm text-muted-foreground">Phone number ID {whatsapp.phoneNumberId}</span>
              ) : null}
            </div>
            <ul className="grid gap-1 text-sm">
              {checks.map(([label, ok]) => (
                <li key={label}>
                  {ok ? "Ready" : "Missing"} · {label}
                </li>
              ))}
            </ul>
            <div className="grid gap-1.5">
              <Label htmlFor="webhook">Webhook path</Label>
              <div className="flex gap-2">
                <Input id="webhook" readOnly value="/api/webhooks/whatsapp" />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const url = `${window.location.origin}/api/webhooks/whatsapp`;
                    void navigator.clipboard.writeText(url).then(
                      () => toast.success("Full webhook URL copied."),
                      () => toast.error("Could not copy."),
                    );
                  }}
                >
                  Copy URL
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Meta calls this path on your public HTTPS origin. Copy URL includes the origin. Subscribe the app to the messages field.
                {whatsapp.workspaceSlug ? ` Inbound traffic is filed under ${whatsapp.workspaceSlug}.` : " Set WHATSAPP_WORKSPACE_SLUG when more than one firm exists."}
              </p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Invoice bank &amp; UPI details</CardTitle>
            <CardDescription>Printed on the GST tax invoice with a UPI QR code. Leave everything empty to hide this section.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={async (event) => {
                event.preventDefault();
                try {
                  setBank(await api<typeof bank>("/api/settings/invoice", { method: "PUT", body: JSON.stringify(bank) }));
                  setBankSaved(true);
                  toast.success("Invoice details saved.");
                } catch (caught) {
                  toast.error(caught instanceof Error ? caught.message : "Could not save.");
                }
              }}
            >
              {([["bankName", "Bank name"], ["bankAccount", "Account number"], ["bankIfsc", "IFSC"], ["upiId", "UPI ID"]] as const).map(([key, label]) => (
                <label key={key} className="grid gap-1 text-xs font-bold text-muted-foreground">
                  {label}
                  <input
                    className="h-9 rounded-lg border bg-card px-3 text-sm font-normal text-foreground"
                    value={bank[key]}
                    onChange={(event) => { setBankSaved(false); setBank({ ...bank, [key]: event.target.value }); }}
                    placeholder={key === "upiId" ? "name@bank" : key === "bankIfsc" ? "HDFC0001234" : ""}
                  />
                </label>
              ))}
              <div className="flex items-center gap-3 sm:col-span-2">
                <Button type="submit">Save invoice details</Button>
                {bankSaved ? <span className="text-xs text-muted-foreground">Saved</span> : null}
              </div>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Team</CardTitle>
            <CardDescription>Admins and staff share the inbox. Each outbound message records who sent it.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ul className="divide-y rounded-lg border">
              {members.map((member) => (
                <li key={member.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div>
                    <p className="text-sm font-medium">{member.name}</p>
                    <p className="text-xs text-muted-foreground">{member.email}</p>
                  </div>
                  <Badge variant="secondary">{roleLabel(member.role)}</Badge>
                </li>
              ))}
            </ul>
            {session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN" ? (
              <form onSubmit={(event) => void addStaff(event)} className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor="staff-name">New staff member</Label>
                  <Input id="staff-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" required />
                </div>
                <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" aria-label="Staff email" required />
                <Input type="password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password" aria-label="Staff password" required />
                <Button type="submit" className="sm:col-span-2" disabled={pending}>
                  {pending ? "Adding…" : "Add staff"}
                </Button>
              </form>
            ) : (
              <p className="text-sm text-muted-foreground">Only an admin can add staff.</p>
            )}
          </CardContent>
        </Card>
        {session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN" ? (
          <Card>
            <CardHeader>
              <CardTitle>Tally connector</CardTitle>
              <CardDescription>
                Generate a token on this desk, then paste it into connector.env on the Windows PC that runs Tally. The token is shown once.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void api<{ token: { token: string } }>("/api/connector/token", {
                    method: "POST",
                    body: JSON.stringify({ label: connectorLabel }),
                  }).then(
                    (payload) => {
                      setFreshToken(payload.token.token);
                      toast.success("Connector token created.");
                    },
                    (caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not create a token."),
                  );
                }}
              >
                <Input value={connectorLabel} onChange={(event) => setConnectorLabel(event.target.value)} aria-label="Connector label" />
                <Button type="submit">Create token</Button>
              </form>
              {freshToken ? <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">{freshToken}</p> : null}
              <ul className="text-sm">
                {tokens.map((token) => (
                  <li key={token.id} className="flex items-center justify-between gap-2 py-1">
                    <span>{token.label} · {token.lastSeenAt ? `seen ${new Date(token.lastSeenAt).toLocaleString()}` : "not seen yet"}</span>
                    <button
                      type="button"
                      className="text-xs text-destructive"
                      onClick={() => {
                        void api<{ tokens: { id: string; label: string; lastSeenAt: string | null }[] }>(`/api/connector/token?id=${token.id}`, { method: "DELETE" })
                          .then((payload) => setTokens(payload.tokens))
                          .catch((caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not revoke."));
                      }}
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
              <div>
                <p className="text-sm font-medium">Unknown WhatsApp numbers</p>
                <p className="text-xs text-muted-foreground">They receive a not-registered reply. Their message text is not stored, and no client data is sent.</p>
                {unknownNumbers.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">None yet.</p> : null}
                <ul className="mt-2 text-sm">
                  {unknownNumbers.map((row) => (
                    <li key={row.id}>{row.phone} · {row.replyStatus}</li>
                  ))}
                </ul>
              </div>
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle>Approved templates</CardTitle>
            <CardDescription>These names are what Practiq sends. Create the same names in WhatsApp Manager before live mode.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {templates.length === 0 ? <p className="text-sm text-muted-foreground">No templates yet.</p> : null}
            {templates.map((template) => (
              <div key={template.id} className="rounded-lg border px-3 py-2">
                <p className="text-sm font-medium">
                  {template.name} <span className="text-muted-foreground">· {template.language} · {template.status}</span>
                </p>
                <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">{template.body}</p>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Not in this build</CardTitle>
            <CardDescription>The hooks exist so later phases have a place to land. Nothing here runs.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {ROADMAP.map((item) => (
              <div key={item.id} className="rounded-lg border px-3 py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{item.title}</p>
                  <Badge variant="outline">{item.phase}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{item.summary}</p>
                <p className="mt-2 font-mono text-[11px] text-muted-foreground">{item.module}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
