"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import {
  buildAuth0SignUpHref,
  DATA_POLICY_POINTS,
  POLICY_UPDATED,
  saveRegistrationPolicyAck,
} from "@/lib/privacy";
import { Icon } from "./Icon";

export function DataPolicyConsentForm({
  returnTo,
  onCancel,
  onProceed,
  idPrefix,
  onPolicyLinkClick,
}: {
  returnTo?: string;
  onCancel?: () => void;
  onProceed?: (href: string) => void;
  idPrefix?: string;
  onPolicyLinkClick?: () => void;
}) {
  const generatedId = useId();
  const baseId = idPrefix ? `${idPrefix}-${generatedId}` : generatedId;
  const checkboxId = `${baseId}-accept`;
  const hintId = `${baseId}-hint`;
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!accepted || busy) return;
    setBusy(true);
    try {
      if (typeof fetch === "function") {
        await fetch("/api/privacy/pre-register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accepted: true }),
        }).catch(() => {});
      }
    } catch {
      // Ignore network/test-env failures here; post-auth gate re-checks safely.
    }
    saveRegistrationPolicyAck();
    const href = buildAuth0SignUpHref(returnTo);
    if (onProceed) {
      onProceed(href);
    } else {
      window.location.assign(href);
    }
    setBusy(false);
  }

  return (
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
        <Link href="/privacy" onClick={onPolicyLinkClick}>
          Read full Cookie &amp; Data Privacy Policy
        </Link>
      </p>
      <form className="policy-form" onSubmit={handleSubmit}>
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
            I have read and accept the Campus Device Hub Data Privacy Policy for creating an
            account, managing campus device loans, and receiving transactional loan emails.
          </span>
        </label>
        <p id={hintId} className="muted small">
          Accept the data policy to continue to Auth0 account registration.
        </p>
        <div className="modal-foot">
          {onCancel && (
            <button type="button" className="btn" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary" disabled={!accepted || busy} aria-busy={busy}>
            {busy ? "Continuing…" : "Accept & continue to registration"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function RegisterTrigger({
  returnTo,
  label,
  className,
  onProceed,
}: {
  returnTo?: string;
  label?: string;
  className?: string;
  onProceed?: (href: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [sessionKey, setSessionKey] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = "";
      setSessionKey((k) => k + 1);
    };
    dialog.addEventListener("close", handleClose);

    // Progressive-enhancement light dismiss for browsers without <dialog closedby>.
    let cleanupFallback: (() => void) | undefined;
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = outside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && outside(e)) dialog.close();
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      cleanupFallback = () => {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      cleanupFallback?.();
    };
  }, []);

  function openModal() {
    setSessionKey((k) => k + 1);
    dialogRef.current?.showModal();
  }

  function closeModal() {
    dialogRef.current?.close();
  }

  function handleProceed(href: string) {
    closeModal();
    if (onProceed) {
      onProceed(href);
    } else {
      window.location.assign(href);
    }
  }

  return (
    <>
      <button type="button" className={className ?? "btn"} onClick={openModal}>
        {label ?? "Register"}
      </button>
      <dialog
        ref={dialogRef}
        className="modal policy-modal"
        aria-labelledby={titleId}
        {...({ closedby: "any" } as Record<string, string>)}
      >
        <div className="modal-head">
          <div>
            <span className="eyebrow">
              <Icon name="shield" size={14} /> Account registration · Updated {POLICY_UPDATED}
            </span>
            <h1 id={titleId}>Data privacy policy before registering</h1>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={closeModal}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <p className="muted small">
          Review how Campus Device Hub collects and protects your personal data before creating your
          Auth0 campus account.
        </p>
        <DataPolicyConsentForm
          key={sessionKey}
          returnTo={returnTo}
          onCancel={closeModal}
          onProceed={handleProceed}
          onPolicyLinkClick={closeModal}
        />
      </dialog>
    </>
  );
}
