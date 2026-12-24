import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { CookieConsentBanner } from "@/components/CookieConsentBanner";
import { PostAuthPolicyGate } from "@/components/PostAuthPolicyGate";
import { BagProvider } from "@/lib/bag";
import { getViewer } from "@/lib/viewer";
import { themeInitScript } from "@/components/ThemeToggle";
import "./globals.css";

export const metadata: Metadata = {
  title: "Campus Device Hub — Resource Center",
  description:
    "Campus device loan catalogue, reservations and staff desk",
};

export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const viewer = await getViewer();
  const envName = process.env.APP_ENV_NAME || "local";
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeInitScript }} /></head>
      <body>
        <a href="#main" className="skip">Skip to content</a>
        <BagProvider>
          <div className="wrap">
            <AppHeader viewer={viewer} />
            <main id="main">{children}</main>
          </div>
          <footer className="foot">
            <div className="foot-inner">
              <span className="foot-brand">Campus Device Hub</span>
              <Link className="small" href="/privacy">Privacy &amp; cookies</Link>
              <a className="small" href="/image-credits">Image credits</a>
              <span className="muted small">Resource Center device loans · environment: {envName}</span>
            </div>
          </footer>
          <CookieConsentBanner signedIn={viewer.signedIn} />
          <PostAuthPolicyGate
            signedIn={viewer.signedIn}
            dataPolicyAccepted={Boolean(viewer.dataPolicyAccepted)}
            hasPendingPreRegisterConsent={Boolean(viewer.hasPendingPreRegisterConsent)}
            email={viewer.email}
          />
        </BagProvider>
      </body>
    </html>
  );
}
