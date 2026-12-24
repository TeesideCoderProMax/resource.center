"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import {
  DATA_POLICY_POINTS,
  POLICY_UPDATED,
  saveRegistrationPolicyAck,
} from "@/lib/privacy";
import { Icon } from "./Icon";

/**
 * Ensures any signed-in user who registered via Auth0 without accepting our Data Privacy
 * Policy first (e.g. clicking "Sign in" and switching to "Sign up" on Auth0) must accept
 * it before using the app. Users who already accepted through our Register flow carry a
 * signed pre-register cookie and are promoted automatically without a duplicate prompt.
 */
export function PostAuthPolicyGate({
  signedIn,
  dataPolicyAccepted,
  hasPendingPreRegisterConsent,
  email,
}: {
  signedIn: boolean;
  dataPolicyAccepted: boolean;
  hasPendingPreRegisterConsent: boolean;
  email: string | null;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const promotedRef = useRef(false);
  const titleId = useId();
  const checkboxId = useId();
  const hintId = useId();
  const dismissHintId = useId();

  const [promoted, setPromoted] = useState(false);
  const [promotionFailed, setPromotionFailed] = useState(false);
  const [acceptedDone, setAcceptedDone] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissHint, setDismissHint] = useState(false);

  const shouldPromote =
    signedIn &&
    !dataPolicyAccepted &&
    !acceptedDone &&
    !promoted &&
    hasPendingPreRegisterConsent &&
    !promotionFailed;

  const shouldBlock =
    signedIn &&
    !dataPolicyAccepted &&
    !acceptedDone &&
    !promoted &&
    (!hasPendingPreRegisterConsent || promotionFailed) &&
    pathname !== "/privacy";

  useEffect(() => {
    if (!shouldPromote || promotedRef.current) return;
    promotedRef.current = true;
    let active = true;

    fetch("/api/privacy/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "promote" }),
    })
      .then((res) => {
        if (!active) return;
        if (!res.ok) {
          setPromotionFailed(true);
          return;
        }
        saveRegistrationPolicyAck();
        setPromoted(true);
        router.refresh();
      })
      .catch(() => {
        if (!active) return;
        setPromotionFailed(true);
      });

    return () => {
      active = false;
    };
  }, [shouldPromote, router]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const onCancel = (e: Event) => {
      e.preventDefault();
      setDismissHint(true);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissHint(true);
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("keydown", onKeyDown);

    if (shouldBlock) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }

    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("keydown", onKeyDown);
    };
  }, [shouldBlock]);

  async function handleAccept(e: React.FormEvent<HTMLFormElement>) {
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
      saveRegistrationPolicyAck();
      setAcceptedDone(true);
      dialogRef.current?.close();
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!shouldBlock) return null;

  return (
    <dialog
      ref={dialogRef}
      className="modal policy-modal"
      aria-labelledby={titleId}
      {...({ closedby: "none" } as Record<string, string>)}
    >
      <div className="modal-head">
        <div>
          <span className="eyebrow">
            <Icon name="shield" size={14} /> Account activation · Updated {POLICY_UPDATED}
          </span>
          <h1 id={titleId}>Accept the data privacy policy to continue</h1>
        </div>
      </div>
      <p className="muted small">
        {email ? (
          <>
            You signed in as <strong>{email}</strong> without previously accepting our Data
            Privacy Policy (for example, after switching from Sign in to Sign up on Auth0). Review
            and accept the policy below to continue using Campus Device Hub.
          </>
        ) : (
          "You signed in without previously accepting our Data Privacy Policy (for example, after switching from Sign in to Sign up on Auth0). Review and accept the policy below to continue using Campus Device Hub."
        )}
      </p>
      <div className="policy-content">
        <ul className="policy-list">
          {DATA_POLICY_POINTS.map((point) => (
            <li key={point.title}>
              <strong>{point.title}</strong>
              <span className="muted small">{point.detail}</span>
            </li>
          ))}
        </ul>
        <p className="small policy-full-link">
          <Link href="/privacy" onClick={() => dialogRef.current?.close()}>
            Read full Cookie &amp; Data Privacy Policy
          </Link>
        </p>
        <p
          id={dismissHintId}
          className="muted small policy-dismiss-hint"
          aria-live="polite"
          style={{ visibility: dismissHint ? "visible" : "hidden" }}
        >
          Accept the data privacy policy or sign out to close this dialog.
        </p>
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        <form className="policy-form" onSubmit={handleAccept}>
          <label htmlFor={checkboxId} className="check policy-check">
            <input
              id={checkboxId}
              type="checkbox"
              checked={accepted}
              disabled={busy}
              onChange={(e) => {
                setAccepted(e.target.checked);
                if (e.target.checked) setDismissHint(false);
              }}
              aria-describedby={dismissHint ? `${hintId} ${dismissHintId}` : hintId}
            />
            <span>
              I have read and accept the Campus Device Hub Data Privacy Policy for my campus
              account, device loans, and transactional loan emails.
            </span>
          </label>
          <p id={hintId} className="muted small">
            Acceptance is required before reserving devices or using your account.
          </p>
          <div className="modal-foot">
            <a className="btn" href="/auth/logout">
              Sign out
            </a>
            <button type="submit" className="btn primary" disabled={!accepted || busy} aria-busy={busy}>
              {busy ? "Saving…" : "Accept & continue"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
