import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  buildAuth0SignUpHref,
  clearCookieConsent,
  CONSENT_CHANGED_EVENT,
  COOKIE_CONSENT_KEY,
  DATA_POLICY_ACK_KEY,
  POLICY_UPDATED,
  readCookieConsent,
  readRegistrationPolicyAck,
  sanitizeReturnTo,
  saveCookieConsent,
  saveRegistrationPolicyAck,
} from "./privacy";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("saves, reads, and clears versioned cookie consent and dispatches change events", () => {
  const onChange = vi.fn();
  window.addEventListener(CONSENT_CHANGED_EVENT, onChange);

  expect(readCookieConsent()).toBeNull();

  const saved = saveCookieConsent();
  expect(saved.version).toBe(POLICY_UPDATED);
  expect(readCookieConsent()).toEqual(saved);
  expect(store.has(COOKIE_CONSENT_KEY)).toBe(true);
  expect(onChange).toHaveBeenCalledTimes(1);

  clearCookieConsent();
  expect(readCookieConsent()).toBeNull();
  expect(store.has(COOKIE_CONSENT_KEY)).toBe(false);
  expect(onChange).toHaveBeenCalledTimes(2);

  window.removeEventListener(CONSENT_CHANGED_EVENT, onChange);
});

test("ignores stored records with outdated version or invalid shape", () => {
  store.set(COOKIE_CONSENT_KEY, JSON.stringify({ version: "2020-01-01", acceptedAt: "2020-01-01T00:00:00Z" }));
  expect(readCookieConsent()).toBeNull();

  store.set(COOKIE_CONSENT_KEY, "{not-json");
  expect(readCookieConsent()).toBeNull();

  store.set(DATA_POLICY_ACK_KEY, JSON.stringify({ version: POLICY_UPDATED, acceptedAt: "" }));
  expect(readRegistrationPolicyAck()).toBeNull();
});

test("saves registration acknowledgement and handles blocked localStorage without throwing", () => {
  const saved = saveRegistrationPolicyAck();
  expect(saved.version).toBe(POLICY_UPDATED);
  expect(readRegistrationPolicyAck()).toEqual(saved);

  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  });

  expect(readCookieConsent()).toBeNull();
  expect(saveCookieConsent().version).toBe(POLICY_UPDATED);
  expect(() => clearCookieConsent()).not.toThrow();
});

test("sanitizes returnTo and builds Auth0 signup hrefs safely", () => {
  expect(sanitizeReturnTo("/devices/ipad")).toBe("/devices/ipad");
  expect(sanitizeReturnTo("  /reservations?tab=1 ")).toBe("/reservations?tab=1");
  expect(sanitizeReturnTo("//evil.example/phish")).toBeUndefined();
  expect(sanitizeReturnTo("https://evil.example")).toBeUndefined();
  expect(sanitizeReturnTo("")).toBeUndefined();

  expect(buildAuth0SignUpHref()).toBe("/auth/login?screen_hint=signup");
  expect(buildAuth0SignUpHref("/")).toBe("/auth/login?screen_hint=signup");
  expect(buildAuth0SignUpHref("//evil.example")).toBe("/auth/login?screen_hint=signup");
  expect(buildAuth0SignUpHref("https://evil.example")).toBe("/auth/login?screen_hint=signup");
  expect(buildAuth0SignUpHref("/devices/ipad?days=2")).toBe(
    "/auth/login?screen_hint=signup&returnTo=%2Fdevices%2Fipad%3Fdays%3D2",
  );
});
