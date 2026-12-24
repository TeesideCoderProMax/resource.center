import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { DataPolicyConsentForm } from "@/components/RegisterPolicyModal";
import { POLICY_UPDATED, sanitizeReturnTo } from "@/lib/privacy";
import { getViewer } from "@/lib/viewer";

export const metadata: Metadata = {
  title: "Register — Data Privacy Policy — Campus Device Hub",
  description:
    "Review and accept the Campus Device Hub Data Privacy Policy before creating an account.",
};

export const dynamic = "force-dynamic";

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const [viewer, params] = await Promise.all([getViewer(), searchParams]);
  const rawReturnTo = typeof params.returnTo === "string" ? params.returnTo : undefined;
  const safeReturnTo = sanitizeReturnTo(rawReturnTo);

  if (!viewer.authConfigured) {
    return (
      <section className="glass panel-lg panel">
        <h1>Sign-in not configured</h1>
        <p className="muted">
          This environment has no Auth0 settings, so account registration is unavailable.
        </p>
      </section>
    );
  }

  if (viewer.signedIn) {
    return (
      <section className="glass panel-lg panel">
        <h1>Already signed in</h1>
        <p className="muted">
          You are currently signed in as {viewer.email ?? "your campus account"}.
        </p>
        <div className="row-start">
          <Link href="/" className="btn primary">
            Browse catalogue
          </Link>
          <Link href="/privacy" className="btn">
            View privacy policy
          </Link>
        </div>
      </section>
    );
  }

  return (
    <>
      <nav aria-label="Breadcrumbs" className="crumbs">
        <ol>
          <li>
            <Link href="/">
              <Icon name="home" size={14} /> Catalog
            </Link>
          </li>
          <li>
            <Link href="/register" aria-current="page" className="accent">
              Register
            </Link>
          </li>
        </ol>
      </nav>

      <header className="page-head">
        <div>
          <span className="eyebrow">
            <Icon name="shield" size={14} /> Account registration · Updated {POLICY_UPDATED}
          </span>
          <h1>Data privacy policy before registering</h1>
          <p className="muted">
            Review how Campus Device Hub collects and protects your personal data before creating
            your Auth0 campus account.
          </p>
        </div>
      </header>

      <section className="glass panel-lg policy-page-card" aria-label="Data privacy policy">
        <DataPolicyConsentForm returnTo={safeReturnTo} idPrefix="register-page" />
      </section>
    </>
  );
}
