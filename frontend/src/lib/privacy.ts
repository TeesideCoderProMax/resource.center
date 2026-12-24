export const POLICY_UPDATED = "2026-12-24";
export const COOKIE_CONSENT_KEY = "rc-cookie-consent:v1";
export const DATA_POLICY_ACK_KEY = "rc-data-policy-ack:v1";
export const CONSENT_CHANGED_EVENT = "rc-privacy-consent-changed";
export const PRE_REGISTER_COOKIE = "rc_data_policy_pre";
export const POLICY_ACK_COOKIE = "rc_data_policy_ack";
export const DATA_POLICY_CLAIM = "https://resource-center.campus/data_policy_version";

export interface ConsentRecord {
  version: string;
  acceptedAt: string;
}

export interface StorageItem {
  name: string;
  kind: string;
  appliesTo: string;
  purpose: string;
  lifespan: string;
}

export interface DataPolicyPoint {
  title: string;
  detail: string;
}

export const STORAGE_ITEMS: StorageItem[] = [
  {
    name: "__session",
    kind: "Strictly necessary cookie (HttpOnly, SameSite=Lax, encrypted)",
    appliesTo: "Signed-in users",
    purpose:
      "Keeps your Auth0 BFF session on the server; access tokens never reach browser scripts.",
    lifespan: "Session / until sign-out or expiry",
  },
  {
    name: "Auth0 OIDC cookies",
    kind: "Strictly necessary cookie (HttpOnly, SameSite=Lax)",
    appliesTo: "During sign-in or registration",
    purpose:
      "Protects PKCE, state, and nonce checks during Auth0 login and logout redirects.",
    lifespan: "Short-lived (minutes)",
  },
  {
    name: PRE_REGISTER_COOKIE,
    kind: "Strictly necessary cookie (HttpOnly, SameSite=Lax, HMAC-signed)",
    appliesTo: "During account registration",
    purpose:
      "Confirms you accepted the Data Privacy Policy before redirecting to Auth0 sign-up so you are not prompted again on return.",
    lifespan: "30 minutes (cleared automatically after sign-up completes)",
  },
  {
    name: POLICY_ACK_COOKIE,
    kind: "Strictly necessary cookie (HttpOnly, SameSite=Lax, HMAC-signed)",
    appliesTo: "Signed-in users",
    purpose: `Records your per-account acceptance of the Data Privacy Policy (${POLICY_UPDATED}) bound to your Auth0 user ID (sub).`,
    lifespan: "1 year (or until policy version updates)",
  },
  {
    name: "theme",
    kind: "Browser storage (localStorage)",
    appliesTo: "All visitors",
    purpose: "Saves your light or dark display mode preference in this browser.",
    lifespan: "Until cleared in browser",
  },
  {
    name: "loan-bag:v1",
    kind: "Browser storage (localStorage)",
    appliesTo: "Borrowers",
    purpose:
      "Saves unsubmitted loan bag selections (models, start dates, and 1–2 day durations) in this browser.",
    lifespan: "Until submitted or cleared",
  },
  {
    name: COOKIE_CONSENT_KEY,
    kind: "Browser storage (localStorage)",
    appliesTo: "Anonymous visitors",
    purpose: `Records acceptance of this Cookie & Data Privacy Policy (${POLICY_UPDATED}).`,
    lifespan: "Until policy version updates or browser storage is cleared",
  },
  {
    name: DATA_POLICY_ACK_KEY,
    kind: "Browser storage (localStorage)",
    appliesTo: "Account registration",
    purpose:
      "Records acknowledgement timestamp of the Data Privacy Policy before Auth0 sign-up.",
    lifespan: "Until browser storage is cleared",
  },
];

export const DATA_POLICY_POINTS: DataPolicyPoint[] = [
  {
    title: "Account & Campus Role (Auth0)",
    detail:
      "Email address, display name, unique subject ID (sub), login timestamps/count, and campus role (student assigned automatically on sign-up; staff managed by authorised staff).",
  },
  {
    title: "Reservations & Waitlists (Loan Service — Azure PostgreSQL)",
    detail:
      "Your sub, email address, reserved device model/unit IDs, scheduled start/collection/due/return timestamps, and correlation IDs.",
  },
  {
    title: "Transactional Emails & Delivery Records (Notifications Service — Azure Service Bus, Azure Cosmos DB & Resend)",
    detail:
      "Your email address is queued to send reservation, collection, return, waitlist-availability, and overdue emails. Terminal delivery records in Cosmos DB erase the raw recipient email address, and operational logs redact email addresses.",
  },
  {
    title: "No Tracking or Ad Cookies",
    detail:
      "Campus Device Hub uses zero advertising, marketing, or third-party analytics trackers and never sells personal data. Sub-processors are limited to Auth0 (authentication), Microsoft Azure (hosting/databases/queue), and Resend (transactional email).",
  },
  {
    title: "Security & Your Rights",
    detail:
      "Auth0 tokens stay server-side in encrypted HttpOnly cookies (never exposed to browser scripts). Contact Resource Center staff to request access, correction, role updates, or account deletion once active loaned devices are returned.",
  },
];

function readRecord(key: string): ConsentRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (
      rec.version !== POLICY_UPDATED ||
      typeof rec.acceptedAt !== "string" ||
      !rec.acceptedAt.trim()
    ) {
      return null;
    }
    return { version: rec.version, acceptedAt: rec.acceptedAt };
  } catch {
    return null;
  }
}

function emitConsentChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(CONSENT_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch failures in constrained environments.
  }
}

function saveRecord(key: string): ConsentRecord {
  const record: ConsentRecord = {
    version: POLICY_UPDATED,
    acceptedAt: new Date().toISOString(),
  };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, JSON.stringify(record));
    } catch {
      // Storage blocked: keep the in-memory acceptance record for this view.
    }
    emitConsentChanged();
  }
  return record;
}

export function readCookieConsent(): ConsentRecord | null {
  return readRecord(COOKIE_CONSENT_KEY);
}

export function saveCookieConsent(): ConsentRecord {
  return saveRecord(COOKIE_CONSENT_KEY);
}

export function clearCookieConsent(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(COOKIE_CONSENT_KEY);
  } catch {
    // Ignore storage removal errors.
  }
  emitConsentChanged();
}

export function readRegistrationPolicyAck(): ConsentRecord | null {
  return readRecord(DATA_POLICY_ACK_KEY);
}

export function saveRegistrationPolicyAck(): ConsentRecord {
  return saveRecord(DATA_POLICY_ACK_KEY);
}

/** Accept only same-origin relative paths (rejecting protocol-relative and external URLs). */
export function sanitizeReturnTo(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined;
  return trimmed;
}

export function buildAuth0SignUpHref(returnTo?: string | null): string {
  const safe = sanitizeReturnTo(returnTo);
  if (!safe || safe === "/") return "/auth/login?screen_hint=signup";
  return `/auth/login?screen_hint=signup&returnTo=${encodeURIComponent(safe)}`;
}
