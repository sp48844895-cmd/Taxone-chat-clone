"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/components/desk/api";

export default function SetPassword() {
  const params = useSearchParams();
  const [password, setPassword] = useState("");
  return (
    <main className="mx-auto grid max-w-md gap-3 px-4 py-16">
      <h1 className="font-display text-3xl">Set your password</h1>
      <p className="text-sm text-muted-foreground">This link works once and expires 48 hours after it was sent.</p>
      <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
      <Button onClick={() => void api("/api/portal/password", { method: "POST", body: JSON.stringify({ action: "set", token: params.get("token") || "", password }) }).then(() => toast.success("Password saved. You can sign in."), (caught: unknown) => toast.error(caught instanceof Error ? caught.message : "Could not save the password."))}>Save password</Button>
    </main>
  );
}
