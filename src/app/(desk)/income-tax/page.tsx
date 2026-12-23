import { Calculator } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function IncomeTaxPage() {
  return <TallyStubScreen icon={<Calculator size={22} />} title="Income Tax" subtitle="Advance tax and ITR helpers" />;
}