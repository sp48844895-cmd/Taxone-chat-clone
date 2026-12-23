import { BookOpen } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function GstReturnsPage() {
  return <TallyStubScreen icon={<BookOpen size={22} />} title="GST Returns" subtitle="GSTR-1, GSTR-3B and filing checklist" />;
}