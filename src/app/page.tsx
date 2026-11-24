import Link from "next/link";

export default function Home() {
  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <div className="max-w-md text-center">
        <p className="font-display text-5xl text-foreground">Practiq</p>
        <p className="mt-3 text-muted-foreground">
          One WhatsApp desk for the firm. Every client thread, and the name of whoever replied.
        </p>
        <Link
          href="/login"
          className="mt-6 inline-flex h-9 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
        >
          Sign in
        </Link>
      </div>
    </main>
  );
}
