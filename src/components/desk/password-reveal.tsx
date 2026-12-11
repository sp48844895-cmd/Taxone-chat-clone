"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

export type Revealed = { title: string; login: string; password: string; note?: string };

/** Shows a new password once. It is never stored in the browser and cannot be shown again. */
export function PasswordReveal({ value, onClose }: { value: Revealed; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(`Login: ${value.login}\nPassword: ${value.password}`);
      setCopied(true);
      toast.success("Login details copied.");
    } catch {
      toast.error("Copy failed. Select the text and copy it by hand.");
    }
  }

  return (
    <div className="grid gap-2 rounded-xl border border-primary/40 bg-primary/5 p-4 text-sm">
      <p className="font-medium">{value.title}</p>
      <p className="text-muted-foreground">This password is shown only once. Copy it now and give it to the customer.</p>
      <div className="grid gap-1 rounded-lg bg-background p-3 font-mono text-sm">
        <span>Login: {value.login}</span>
        <span>Password: {value.password}</span>
        <span className="font-sans text-xs text-muted-foreground">Sign in at {typeof window === "undefined" ? "" : window.location.origin}/login</span>
      </div>
      {value.note ? <p className="text-xs text-muted-foreground">{value.note}</p> : null}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void copy()}>{copied ? "Copied" : "Copy login"}</Button>
        <Button size="sm" variant="outline" onClick={onClose}>Done, hide it</Button>
      </div>
    </div>
  );
}

export function welcomeNote(welcome: string, replayed: number): string {
  const moved = replayed > 0 ? `${replayed} held message${replayed === 1 ? "" : "s"} moved into the account. ` : "";
  switch (welcome) {
    case "SENT":
      return `${moved}A welcome message went to the customer on WhatsApp.`;
    case "MOCK":
      return `${moved}Mock mode: the welcome message was stored but not sent.`;
    case "FAILED":
      return `${moved}The WhatsApp welcome message failed. Ask the customer to send any message to start.`;
    default:
      return `${moved}No WhatsApp message was sent (WhatsApp only allows a reply within 24 hours of their last message). Ask the customer to send "help".`;
  }
}
