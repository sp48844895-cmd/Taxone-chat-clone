import { Heart } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function SupportPage() {
  return (
    <TallyStubScreen
      icon={<Heart size={22} />}
      title="Support & About"
      subtitle="Practiq × Easy Tally"
      hint="WhatsApp-first books for Indian shops. Need help? Use Settings for workspace details or contact your Practiq admin."
    />
  );
}