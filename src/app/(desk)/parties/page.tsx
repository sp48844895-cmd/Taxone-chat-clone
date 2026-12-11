"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/components/desk/api";

type Party = { id: string; name: string; gstin: string; phone: string; email: string; possibleDuplicate: boolean };
type Payload = { clients: { id: string; name: string }[]; parties: Party[] };

export default function PartiesPage() {
  const [clientId, setClientId] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [name, setName] = useState("");
  const [gstin, setGstin] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [decision, setDecision] = useState<"update" | "new" | "cancel" | "">("");

  function load(id: string) {
    api<Payload>(`/api/parties${id ? `?clientId=${id}` : ""}`).then((next) => {
      setData(next);
      // A customer account has one book, its own number, so open it straight away.
      if (!id && next.clients.length === 1 && next.clients[0]) {
        setClientId(next.clients[0].id);
      }
    }).catch((caught: unknown) => {
      toast.error(caught instanceof Error ? caught.message : "Could not load parties.");
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => load(clientId), 0);
    return () => window.clearTimeout(timer);
  }, [clientId]);

  async function save() {
    if (!clientId) return;
    try {
      await api("/api/parties", { method: "POST", body: JSON.stringify({ clientId, name, gstin, phone, email, decision: decision || undefined }) });
      setName("");
      setDecision("");
      load(clientId);
      toast.success("Party saved.");
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not save the party.";
      if (message.startsWith("Duplicate")) {
        toast.error(`${message} Choose Update existing, Create new, or Cancel.`);
      } else {
        toast.error(message);
      }
    }
  }

  return (
    <div className="mx-auto grid max-w-3xl gap-4 px-4 py-6">
      <h1 className="font-display text-3xl">Parties</h1>
      <p className="text-sm text-muted-foreground">Customers of one client. A duplicate GSTIN, phone, or email asks before anything is overwritten.</p>
      <select className="h-9 rounded-lg border bg-background px-2" value={clientId} onChange={(event) => setClientId(event.target.value)}>
        <option value="">Choose a client</option>
        {data?.clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
      </select>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input placeholder="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <Input placeholder="GSTIN or Unregistered" value={gstin} onChange={(event) => setGstin(event.target.value)} />
        <Input placeholder="Phone" value={phone} onChange={(event) => setPhone(event.target.value)} />
        <Input placeholder="Email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!name || !clientId} onClick={() => void save()}>Save party</Button>
        <Button variant="outline" onClick={() => setDecision("update")}>Update existing</Button>
        <Button variant="outline" onClick={() => setDecision("new")}>Create new</Button>
        <Button variant="outline" onClick={() => setDecision("cancel")}>Cancel</Button>
      </div>
      {decision ? <p className="text-xs text-muted-foreground">Next save will {decision}.</p> : null}
      <ul className="text-sm">{data?.parties.map((party) => <li key={party.id}>{party.name} · {party.gstin || "no GSTIN"} · {party.phone || "no phone"}{party.possibleDuplicate ? " · possible duplicate" : ""}</li>)}</ul>
    </div>
  );
}
