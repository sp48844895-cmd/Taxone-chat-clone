import type { Metadata } from "next";
import { Cormorant, Fraunces, Lato, Outfit, Spline_Sans_Mono } from "next/font/google";

import { Providers } from "@/components/providers";

import "./globals.css";

const lato = Lato({ variable: "--font-lato", subsets: ["latin"], weight: ["400", "700"] });
const splineMono = Spline_Sans_Mono({ variable: "--font-spline-mono", subsets: ["latin"], weight: ["500"] });
const cormorant = Cormorant({ variable: "--font-cormorant", subsets: ["latin"], weight: ["600", "700"] });
const outfit = Outfit({ variable: "--font-outfit", subsets: ["latin"], weight: ["400", "500", "600", "700"] });
const fraunces = Fraunces({ variable: "--font-fraunces", subsets: ["latin"], weight: ["600", "700"] });

const THEME_SCRIPT =
  "try{var d=localStorage.getItem('practiq-theme')==='dark';if(d){document.documentElement.classList.add('dark');document.documentElement.setAttribute('data-theme','dark')}}catch(e){}";

export const metadata: Metadata = {
  title: "Practiq",
  description: "WhatsApp-first accounting for Indian small businesses.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={[lato.variable, splineMono.variable, cormorant.variable, outfit.variable, fraunces.variable, "h-full antialiased"].join(" ")}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full bg-background text-foreground">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
