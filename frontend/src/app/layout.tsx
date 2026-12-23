import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Newsreader } from "next/font/google";

import RouteFocus from "@/components/shell/RouteFocus";
import { CONTENT_ID } from "@/components/shell/routes";
import SiteHeader from "@/components/SiteHeader";
import AiBusyNotice from "@/components/usage/AiBusyNotice";
import ServerWakeBanner from "@/components/waiting/ServerWakeBanner";
import { AuthProvider } from "@/context/AuthContext";

import "./globals.css";

/* Interface, headings and figures. The width axis lets headings run slightly
   narrow without a second family. */
const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-instrument",
});

/* The interviewer's voice: questions and assessment prose. Not preloaded; it
   is never above the fold on the first route a visitor lands on. */
const newsreader = Newsreader({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-newsreader",
  preload: false,
});

export const metadata: Metadata = {
  title: {
    default: "Interview Intelligence",
    template: "%s | Interview Intelligence",
  },
  description:
    "Adaptive AI interviews that analyze your answers, verify resume claims, track your knowledge state, and decide what to ask next.",
  applicationName: "Interview Intelligence",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${instrumentSans.variable} ${newsreader.variable}`}
      suppressHydrationWarning
    >
      <body>
        <a className="skip-link" href={`#${CONTENT_ID}`}>
          Skip to content
        </a>
        <AuthProvider>
          <SiteHeader />
          <ServerWakeBanner />
          {/* Focus target for the skip link and for route changes. */}
          <div id={CONTENT_ID} tabIndex={-1} className="app-content">
            {children}
          </div>
          <RouteFocus />
          <AiBusyNotice />
        </AuthProvider>
      </body>
    </html>
  );
}
