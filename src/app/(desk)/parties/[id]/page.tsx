import { redirect } from "next/navigation";

export default function PartyDetailPage() {
  redirect("/app?m=purchases");
}