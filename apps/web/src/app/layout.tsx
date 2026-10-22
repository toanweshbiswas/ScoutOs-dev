import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Script from "next/script";
import { ensureExtensionPaired } from "./actions";
import { ExtensionAutoPair } from "@/components/forms";
import { bootScript } from "@/components/client";
import { SESSION_COOKIE, sessionUserId } from "@/lib/auth";
import { LocalDataProvider } from "@/components/local-data";
import { deviceName, keepsLocalCopy } from "@/lib/local-mode";
import "./globals.css";

export const metadata: Metadata = { title: "SapienOs", description: "What changed across your LinkedIn network" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const signedIn = Boolean((await cookies()).get(SESSION_COOKIE));
  // The on-device copy (offline-first, docs/powersync.md): the Mac app, and computers' browsers (lib/local-mode.ts).
  const ua = (await headers()).get("user-agent") ?? "";
  const localUser = signedIn && keepsLocalCopy(ua) ? await sessionUserId() : null;
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Script id="theme-boot" strategy="beforeInteractive">
          {bootScript}
        </Script>
        {signedIn && <ExtensionAutoPair ensure={ensureExtensionPaired} />}
        {localUser ? (
          <LocalDataProvider userId={localUser} device={deviceName(ua)}>
            {children}
          </LocalDataProvider>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
