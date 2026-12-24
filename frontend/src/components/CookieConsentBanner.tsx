"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  CONSENT_CHANGED_EVENT,
  COOKIE_CONSENT_KEY,
  readCookieConsent,
  saveCookieConsent,
  type ConsentRecord,
} from "@/lib/privacy";
import { Icon } from "./Icon";

export function CookieConsentBanner({ signedIn }: { signedIn: boolean }) {
  const [hydrated, setHydrated] = useState(false);
  const [consent, setConsent] = useState<ConsentRecord | null>(null);

  useEffect(() => {
    if (signedIn) {
      delete document.documentElement.dataset.cookieBanner;
      setHydrated(true);
      setConsent(null);
      return;
    }

    const sync = () => {
      setConsent(readCookieConsent());
    };
    sync();
    setHydrated(true);

    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === COOKIE_CONSENT_KEY) sync();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(CONSENT_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(CONSENT_CHANGED_EVENT, sync);
    };
  }, [signedIn]);

  const visible = !signedIn && hydrated && !consent;

  useEffect(() => {
    if (visible) {
      document.documentElement.dataset.cookieBanner = "open";
    } else {
      delete document.documentElement.dataset.cookieBanner;
    }
    return () => {
      delete document.documentElement.dataset.cookieBanner;
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <aside className="cookie-banner glass" aria-labelledby="cookie-banner-title">
      <div className="cookie-banner-copy">
        <h2 id="cookie-banner-title">
          <Icon name="shield" size={18} /> Cookie &amp; data privacy
        </h2>
        <p className="muted small">
          Campus Device Hub uses strictly necessary sign-in cookies and local browser storage
          (theme preference and unsubmitted loan bag). We do not use advertising or tracking cookies.
        </p>
      </div>
      <div className="cookie-banner-actions">
        <Link href="/privacy" className="btn">Read policy</Link>
        <button
          type="button"
          className="btn primary"
          onClick={() => setConsent(saveCookieConsent())}
        >
          Accept policy
        </button>
      </div>
    </aside>
  );
}
