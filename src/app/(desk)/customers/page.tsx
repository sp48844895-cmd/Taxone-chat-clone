"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { api } from "@/components/desk/api";
import { PasswordReveal, welcomeNote, type Revealed } from "@/components/desk/password-reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Customer = {
  id: string;
  name: string;
  phoneDisplay: string;
  login: string;
  status: "ACTIVE" | "DISABLED";
  createdAt: string;
  vouchers: number;
  parties: number;
  messages: number;
  lastMessageAt: string | null;
  entries: number;
};
type Created = { name: string; login: string; password: string; replayed: number; welcome: string };

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { dateStyle: "medium" });
}

export default function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      api<{ customers: Customer[] }>("/api/customers")
        .then((data) => setCustomers(data.customers))
        .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not load customers."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function add() {
    setBusy("add");
    try {
      const data = await api<{ created: Created; customers: Customer[] }>("/api/customers", {
        method: "POST",
        body: JSON.stringify({ name, phone, email }),
      });
      setCustomers(data.customers);
      setName("");
      setPhone("");
      setEmail("");
      setRevealed({
        title: `Customer account created for ${data.created.name}`,
        login: data.created.login,
        password: data.created.password,
        note: welcomeNote(data.created.welcome, data.created.replayed),
      });
      toast.success("Customer added.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not add the customer.");
    } finally {
      setBusy(null);
    }
  }

  async function act(customer: Customer, action: "reset-password" | "disable" | "enable") {
    if (action === "disable" && !window.confirm(`Disable ${customer.name}? They are signed out and the bot stops saving their entries.`)) {
      return;
    }
    if (action === "reset-password" && !window.confirm(`Make a new password for ${customer.name}? The old one stops working.`)) {
      return;
    }
    setBusy(customer.id);
    try {
      const data = await api<{ customers: Customer[]; reset?: { login: string; password: string } }>(`/api/customers/${customer.id}`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      setCustomers(data.customers);
      if (data.reset) {
        setRevealed({ title: `New password for ${customer.name}`, login: data.reset.login, password: data.reset.password });
      }
      toast.success(action === "reset-password" ? "Password reset." : action === "disable" ? "Customer disabled." : "Customer enabled.");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Could not update the customer.");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="p-6 text-sm text-destructive">{error}</p>;
  return (
    <div className="mx-auto grid max-w-4xl gap-5 overflow-y-auto px-4 py-6">
      <div>
        <h1 className="font-display text-3xl">Customers</h1>
        <p className="text-sm text-muted-foreground">
          Each customer has their own account. They send entries on WhatsApp and sign in to see only their own books.
        </p>
      </div>
      {revealed ? <PasswordReveal value={revealed} onClose={() => setRevealed(null)} /> : null}
      <section className="grid gap-3 rounded-xl border p-4">
        <h2 className="font-medium">Add customer</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          <Input placeholder="Firm / customer name" value={name} onChange={(event) => setName(event.target.value)} />
          <Input placeholder="WhatsApp number, e.g. +91 98765 43210" value={phone} onChange={(event) => setPhone(event.target.value)} />
          <Input type="email" placeholder="Login email (optional)" value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div>
          <Button disabled={busy === "add" || name.trim().length < 2 || phone.trim().length < 8} onClick={() => void add()}>
            {busy === "add" ? "Creating…" : "Add customer & create login"}
          </Button>
        </div>
      </section>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Created</th>
              <th className="px-3 py-2">Entries</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(customers ?? []).map((customer) => (
              <tr key={customer.id}>
                <td className="px-3 py-2">
                  <p className="font-medium">{customer.name}</p>
                  <p className="text-xs text-muted-foreground">{customer.phoneDisplay} · login {customer.login}</p>
                </td>
                <td className="px-3 py-2">
                  <Badge variant={customer.status === "ACTIVE" ? "default" : "outline"}>{customer.status === "ACTIVE" ? "Active" : "Disabled"}</Badge>
                </td>
                <td className="px-3 py-2">{day(customer.createdAt)}</td>
                <td className="px-3 py-2">
                  {customer.entries}
                  <p className="text-xs text-muted-foreground">
                    {customer.vouchers} vouchers · {customer.parties} parties · {customer.messages} msgs
                  </p>
                </td>
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="outline" disabled={busy === customer.id} onClick={() => void act(customer, "reset-password")}>
                      Reset password
                    </Button>
                    {customer.status === "ACTIVE" ? (
                      <Button size="sm" variant="outline" disabled={busy === customer.id} onClick={() => void act(customer, "disable")}>
                        Disable
                      </Button>
                    ) : (
                      <Button size="sm" disabled={busy === customer.id} onClick={() => void act(customer, "enable")}>
                        Enable
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {customers && customers.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-muted-foreground">No customers yet. Approve a number or add one above.</td>
              </tr>
            ) : null}
            {!customers ? (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-muted-foreground">Loading…</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
