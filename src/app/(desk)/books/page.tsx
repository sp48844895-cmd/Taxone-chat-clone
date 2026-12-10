import { Suspense } from "react";

import { BooksScreen } from "@/components/desk/books-screen";

export default function BooksPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading books…</p>}>
      <BooksScreen />
    </Suspense>
  );
}
