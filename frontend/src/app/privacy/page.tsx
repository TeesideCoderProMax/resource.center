import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { PrivacyConsentStatus } from "@/components/PrivacyConsentStatus";
import { DATA_POLICY_POINTS, POLICY_UPDATED, STORAGE_ITEMS } from "@/lib/privacy";
import { getViewer } from "@/lib/viewer";

export const metadata: Metadata = {
  title: "Cookie & Data Privacy Policy — Campus Device Hub",
  description:
    "How Campus Device Hub uses essential cookies, local browser storage, and personal data for device loans.",
};

export const dynamic = "force-dynamic";

export default async function PrivacyPage() {
  const viewer = await getViewer();

  return (
    <div className="privacy-sections">
      <nav aria-label="Breadcrumbs" className="crumbs">
        <ol>
          <li>
            <Link href="/">
              <Icon name="home" size={14} /> Catalog
            </Link>
          </li>
          <li>
            <Link href="/privacy" aria-current="page" className="accent">
              Privacy &amp; Cookies
            </Link>
          </li>
        </ol>
      </nav>

      <header className="page-head">
        <div>
          <span className="eyebrow">
            <Icon name="shield" size={14} /> Updated {POLICY_UPDATED}
          </span>
          <h1>Cookie &amp; Data Privacy Policy</h1>
          <p className="muted">
            How Campus Device Hub uses strictly necessary cookies, local browser storage, and
            personal data to run campus equipment loans.
          </p>
        </div>
      </header>

      <PrivacyConsentStatus
        signedIn={viewer.signedIn}
        dataPolicyAccepted={Boolean(viewer.dataPolicyAccepted)}
        dataPolicyAcceptedAt={viewer.dataPolicyAcceptedAt ?? null}
      />

      <section className="glass panel-lg" aria-labelledby="storage-h">
        <h2 id="storage-h">
          <Icon name="info" /> Cookies &amp; browser storage
        </h2>
        <p className="muted small">
          Only essential authentication cookies and local browser preferences are used. No
          advertising, marketing, or third-party analytics trackers are loaded.
        </p>
        <div className="table-wrap">
          <table className="privacy-table">
            <caption>Cookies and browser storage used by Campus Device Hub</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Type</th>
                <th scope="col">Applies to</th>
                <th scope="col">Purpose</th>
                <th scope="col">Lifespan</th>
              </tr>
            </thead>
            <tbody>
              {STORAGE_ITEMS.map((item) => (
                <tr key={item.name}>
                  <td><code>{item.name}</code></td>
                  <td>{item.kind}</td>
                  <td>{item.appliesTo}</td>
                  <td>{item.purpose}</td>
                  <td>{item.lifespan}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass panel-lg" aria-labelledby="personal-data-h">
        <h2 id="personal-data-h">
          <Icon name="user" /> Personal data for registered accounts
        </h2>
        <p className="muted small">
          When you register or sign in with Auth0, the following data is processed strictly to
          operate campus equipment reservations, staff hand-over records, and loan emails.
        </p>
        <ul className="policy-list">
          {DATA_POLICY_POINTS.map((point) => (
            <li key={point.title}>
              <strong>{point.title}</strong>
              <span className="muted small">{point.detail}</span>
            </li>
          ))}
        </ul>
      </section>

      {!viewer.signedIn && viewer.authConfigured && (
        <section className="glass panel-lg privacy-cta" aria-labelledby="privacy-next-h">
          <div>
            <h2 id="privacy-next-h">Ready to create an account?</h2>
            <p className="muted small">
              New campus borrowers review and accept the Data Privacy Policy before continuing to
              Auth0 registration.
            </p>
          </div>
          <div className="row-start">
            <Link href="/register" className="btn primary">
              Continue to registration
            </Link>
            <a href="/auth/login" className="btn">
              Sign in
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
