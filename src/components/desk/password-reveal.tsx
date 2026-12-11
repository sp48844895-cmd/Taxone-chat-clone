"use client";

import { Copy, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

export type Revealed = { title: string; login: string; password: string; note?: string };

/** Shows a new password once, in a dialog. It is never stored in the browser and cannot be shown again. */
export function PasswordReveal({ value, onClose }: { value: Revealed; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  async function copy() {
    try {
      await navigator.clipboard.writeText("Login: " + value.login + "\nPassword: " + value.password + "\nSign in: " + origin + "/login");
      setCopied(true);
      toast.success("Login details copied.");
    } catch {
      toast.error("Copy failed. Select the text and copy it by hand.");
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={value.title}>
      <div className="w-full max-w-md rounded-2xl border bg-card shadow-xl">
        <header className="flex items-start justify-between gap-3 border-b px-5 py-4">
          <div>
            <h2 className="font-display text-2xl font-bold leading-tight">Customer login created</h2>
            <p className="text-sm text-muted-foreground">{value.title}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted"><X className="size-4" /></button>
        </header>
        <div className="grid gap-4 px-5 py-4">
          <p className="flex gap-2 rounded-lg bg-warning-container px-3 py-2 text-sm text-on-warning-container">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <span>This password is shown <b>once</b>. Copy it and share it with the customer over WhatsApp or email before closing.</span>
          </p>
          <dl className="grid gap-3 rounded-xl border bg-surface-low p-4">
            <div><dt className="text-[11px] font-bold tracking-[0.3px] text-muted-foreground uppercase">Login ID</dt><dd className="font-mono text-[15px]">{value.login}</dd></div>
            <div><dt className="text-[11px] font-bold tracking-[0.3px] text-muted-foreground uppercase">One-time password</dt><dd className="font-mono text-lg font-semibold tracking-wide text-primary">{value.password}</dd></div>
            <div><dt className="text-[11px] font-bold tracking-[0.3px] text-muted-foreground uppercase">Sign in at</dt><dd className="font-mono text-xs">{origin}/login</dd></div>
          </dl>
          {value.note ? <p className="text-xs text-muted-foreground">{value.note}</p> : null}
        </div>
        <footer className="flex justify-end gap-2 border-t px-5 py-3">
          <Button variant="outline" onClick={onClose}>Done</Button>
          <Button onClick={() => void copy()}><Copy />{copied ? "Copied" : "Copy Credentials"}</Button>
        </footer>
      </div>
    </div>
  );
}

export function welcomeNote(welcome: string, replayed: number): string {
  const moved = replayed > 0 ? replayed + " held message" + (replayed === 1 ? "" : "s") + " moved into the account. " : "";
  switch (welcome) {
    case "SENT":
      return moved + "A welcome message went to the customer on WhatsApp.";
    case "MOCK":
      return moved + "Mock mode: the welcome message was stored but not sent.";
    case "FAILED":
      return moved + "The WhatsApp welcome message failed. Ask the customer to send any message to start.";
    default:
      return moved + "No WhatsApp message was sent (WhatsApp only allows a reply within 24 hours of their last message). Ask the customer to send \"help\".";
  }
}
