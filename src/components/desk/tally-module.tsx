"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { useSession } from "@/components/desk/shell";
import { TallyScreen } from "@/components/desk/tally-screen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The desk's legacy stylesheet zeroes padding on every element and wins over utility classes, so buttons set theirs inline. */
const PAD = { paddingInline: "0.9rem" } as const;

type Token = { id: string; label: string; lastSeenAt: string | null };

/** The connector tokens an admin hands to the Windows PC that runs Tally. */
function ConnectorTokens() {
  const [label, setLabel] = useState("Office Tally PC");
  const [fresh, setFresh] = useState<string | null>(null);
  const [tokens, setTokens] = useState<Token[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<{ tokens: Token[] }>("/api/connector/token").then((payload) => setTokens(payload.tokens)).catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <section className="grid gap-3 rounded-xl border p-4 text-sm">
      <div>
        <h2 className="font-medium">Tally connector</h2>
        <p className="text-muted-foreground">
          Create a token, then paste it into connector.env on the Windows PC that runs Tally. The token is shown once. The connector only makes
          outgoing calls to this desk; nothing on that PC is opened to the internet.
        </p>
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void api<{ token: { token: string } }>("/api/connector/token", { method: "POST", body: JSON.stringify({ label }) }).then(
            (payload) => {
              setFresh(payload.token.token);
              toast.success("Connector token created.");
              void api<{ tokens: Token[] }>("/api/connector/token").then((next) => setTokens(next.tokens)).catch(() => undefined);
            },
            (caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not create a token."),
          );
        }}
      >
        <Input className="max-w-xs" value={label} onChange={(event) => setLabel(event.target.value)} aria-label="Connector label" />
        <Button style={PAD} type="submit">Create token</Button>
      </form>
      {fresh ? <p className="break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">{fresh}</p> : null}
      <ul>
        {tokens.map((token) => (
          <li key={token.id} className="flex items-center justify-between gap-2 py-1">
            <span>
              {token.label} · {token.lastSeenAt ? "last seen " + new Date(token.lastSeenAt).toLocaleString() : "not connected yet"}
            </span>
            <button
              type="button"
              className="text-xs text-destructive"
              onClick={() => {
                void api<{ tokens: Token[] }>("/api/connector/token?id=" + token.id, { method: "DELETE" })
                  .then((payload) => setTokens(payload.tokens))
                  .catch((caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not revoke."));
              }}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TallyModule() {
  const session = useSession();
  const admin = session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN";
  return (
    <div className="grid gap-4 px-4 py-6">
      {admin ? <ConnectorTokens /> : null}
      <TallyScreen role={session.user.role} />
    </div>
  );
}
