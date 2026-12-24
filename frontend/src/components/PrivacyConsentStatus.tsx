"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  clearCookieConsent,
  CONSENT_CHANGED_EVENT,
  COOKIE_CONSENT_KEY,
  DATA_POLICY_ACK_KEY,
  POLICY_UPDATED,
  readCookieConsent,
  readRegistrationPolicyAck,
  saveCookieConsent,
  saveRegistrationPolicyAck,
  type ConsentRecord,
} from "@/lib/privacy";
import { Icon } from "./Icon";

function fmtTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return (
    dt.toLocaleString("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }) + " UTC"
  );
}

export function PrivacyConsentStatus({
  signedIn,
  dataPolicyAccepted = false,
  dataPolicyAcceptedAt = null,
}: {
  signedIn: boolean;
  dataPolicyAccepted?: boolean;
  dataPolicyAcceptedAt?: string | null;
}) {
  const router = useRouter();
  const checkboxId = useId();
  const hintId = useId();
  const [hydrated, setHydrated] = useState(false);
  const [cookieConsent, setCookieConsent] = useState<ConsentRecord | null>(null);
  const [regAck, setRegAck] = useState<ConsentRecord | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [acceptedLocally, setAcceptedLocally] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => {
      setCookieConsent(readCookieConsent());
      setRegAck(readRegistrationPolicyAck());
    };
    sync();
    setHydrated(true);

    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === COOKIE_CONSENT_KEY || e.key === DATA_POLICY_ACK_KEY) {
        sync();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(CONSENT_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(CONSENT_CHANGED_EVENT, sync);
    };
  }, []);

  async function handleSignedInAccept(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!accepted || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/privacy/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accepted: true }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ?? "Could not save your acceptance. Please try again.");
        setBusy(false);
        return;
      }
      const saved = saveRegistrationPolicyAck();
      setRegAck(saved);
      setAcceptedLocally(true);
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const isAcceptedForAccount = dataPolicyAccepted || acceptedLocally;

  if (!hydrated) {
    return (
      <section className="glass panel-lg privacy-status" aria-labelledby="consent-status-h">
        <h2 id="consent-status-h"><Icon name="shield" /> Your current preference</h2>
        <p className="muted small">Checking this browser&apos;s stored privacy preferences…</p>
      </section>
    );
  }

  return (
    <section className="glass panel-lg privacy-status" aria-labelledby="consent-status-h">
      <div className="row row-wrap">
        <h2 id="consent-status-h"><Icon name="shield" /> Your current preference</h2>
        {signedIn ? (
          isAcceptedForAccount ? (
            <span className="pill pill-in">Accepted</span>
          ) : (
            <span className="pill pill-low">Action required</span>
          )
        ) : cookieConsent ? (
          <span className="pill pill-in">Accepted</span>
        ) : (
          <span className="pill pill-low">Not yet accepted</span>
        )}
      </div>

      {signedIn ? (
        isAcceptedForAccount ? (
          <div className="privacy-status-body">
            <p className="muted">
              Your signed-in session uses strictly necessary encrypted <code>HttpOnly</code> Auth0
              session cookies so access tokens stay server-side.
            </p>
            {dataPolicyAcceptedAt ? (
              <p className="small muted">
                Data Privacy Policy accepted for your account on{" "}
                <strong>{fmtTimestamp(dataPolicyAcceptedAt)}</strong> (version {POLICY_UPDATED}).
              </p>
            ) : regAck ? (
              <p className="small muted">
                Registration data policy acknowledged in this browser on{" "}
                <strong>{fmtTimestamp(regAck.acceptedAt)}</strong> (version {regAck.version}).
              </p>
            ) : (
              <p className="small muted">
                Verified for your signed-in account (version {POLICY_UPDATED}).
              </p>
            )}
          </div>
        ) : (
          <div className="privacy-status-body">
            <p className="muted">
              Please accept the Data Privacy Policy below before reserving devices or using your
              Campus Device Hub account.
            </p>
            {error && (
              <p role="alert" className="alert">
                {error}
              </p>
            )}
            <form className="policy-form" onSubmit={handleSignedInAccept}>
              <label htmlFor={checkboxId} className="check policy-check">
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={accepted}
                  disabled={busy}
                  onChange={(e) => setAccepted(e.target.checked)}
                  aria-describedby={hintId}
                />
                <span>
                  I have read and accept the Campus Device Hub Data Privacy Policy for my campus
                  account, device loans, and transactional loan emails.
                </span>
              </label>
              <p id={hintId} className="muted small">
                Acceptance is required before reserving devices or using your account.
              </p>
              <div className="row-start">
                <button type="submit" className="btn primary" disabled={!accepted || busy} aria-busy={busy}>
                  {busy ? "Saving…" : "Accept & continue"}
                </button>
                <a className="btn" href="/auth/logout">
                  Sign out
                </a>
              </div>
            </form>
          </div>
        )
      ) : cookieConsent ? (
        <div className="privacy-status-body">
          <p className="muted">
            You accepted the Cookie &amp; Data Privacy Policy (version {cookieConsent.version}) on{" "}
            <strong>{fmtTimestamp(cookieConsent.acceptedAt)}</strong>.
          </p>
          <div className="row-start">
            <button
              type="button"
              className="btn"
              onClick={() => {
                clearCookieConsent();
                setCookieConsent(null);
              }}
            >
              Reset cookie notice
            </button>
          </div>
        </div>
      ) : (
        <div className="privacy-status-body">
          <p className="muted">
            You have not yet accepted the Cookie &amp; Data Privacy Policy for anonymous browsing.
          </p>
          <div className="row-start">
            <button
              type="button"
              className="btn primary"
              onClick={() => setCookieConsent(saveCookieConsent())}
            >
              Accept cookie &amp; data policy
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
