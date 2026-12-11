import type { Metadata } from "next";
import { Cormorant, Lato, Spline_Sans_Mono } from "next/font/google";

import { Providers } from "@/components/providers";

import "./globals.css";

const lato = Lato({ variable: "--font-lato", subsets: ["latin"], weight: ["400", "700"] });
const splineMono = Spline_Sans_Mono({ variable: "--font-spline-mono", subsets: ["latin"], weight: ["500"] });
const cormorant = Cormorant({ variable: "--font-cormorant", subsets: ["latin"], weight: ["600", "700"] });

const THEME_SCRIPT = "try{if(localStorage.getItem('practiq-theme')==='dark')document.documentElement.classList.add('dark')}catch(e){}";

export const metadata: Metadata = {
  title: "Practiq",
  description: "WhatsApp-first accounting for Indian small businesses.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={[lato.variable, splineMono.variable, cormorant.variable, "h-full antialiased"].join(" ")} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full bg-background text-foreground">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
