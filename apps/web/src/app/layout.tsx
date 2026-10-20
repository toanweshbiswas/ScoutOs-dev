import type { Metadata } from "next";
import { cookies } from "next/headers";
import Script from "next/script";
import { ensureExtensionPaired } from "./actions";
import { ExtensionAutoPair } from "@/components/forms";
import { bootScript } from "@/components/client";
import { SESSION_COOKIE } from "@/lib/auth";
import "./globals.css";

export const metadata: Metadata = { title: "Connection Signals", description: "What changed across your LinkedIn network" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const signedIn = Boolean((await cookies()).get(SESSION_COOKIE));
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Script id="theme-boot" strategy="beforeInteractive">
          {bootScript}
        </Script>
        {signedIn && <ExtensionAutoPair ensure={ensureExtensionPaired} />}
        {children}
      </body>
    </html>
  );
}
