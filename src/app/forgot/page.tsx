"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/components/desk/api";

export default function ForgotPage() {
  const [email, setEmail] = useState("");
  return (
    <main className="mx-auto grid max-w-md gap-3 px-4 py-16">
      <h1 className="font-display text-3xl">Forgot password</h1>
      <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" />
      <Button onClick={() => void api("/api/portal/password", { method: "POST", body: JSON.stringify({ action: "forgot", email }) }).then(() => toast.success("If that email is on file, a new link is in the outbox or your inbox."))}>Send link</Button>
    </main>
  );
}
