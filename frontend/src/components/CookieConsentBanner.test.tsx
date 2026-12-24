import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clearCookieConsent, COOKIE_CONSENT_KEY, POLICY_UPDATED } from "@/lib/privacy";
import { CookieConsentBanner } from "./CookieConsentBanner";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  delete document.documentElement.dataset.cookieBanner;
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
  delete document.documentElement.dataset.cookieBanner;
  vi.unstubAllGlobals();
});

test("anonymous visitors see the banner, can accept it, and it reappears when cleared", () => {
  render(<CookieConsentBanner signedIn={false} />);

  const banner = screen.getByRole("complementary", { name: "Cookie & data privacy" });
  expect(banner).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Read policy" })).toHaveAttribute("href", "/privacy");
  expect(document.documentElement.dataset.cookieBanner).toBe("open");

  fireEvent.click(screen.getByRole("button", { name: "Accept policy" }));
  expect(screen.queryByRole("complementary", { name: "Cookie & data privacy" })).toBeNull();
  expect(document.documentElement.dataset.cookieBanner).toBeUndefined();

  const saved = JSON.parse(store.get(COOKIE_CONSENT_KEY) ?? "null") as { version: string; acceptedAt: string } | null;
  expect(saved?.version).toBe(POLICY_UPDATED);
  expect(saved?.acceptedAt).toBeTruthy();

  act(() => {
    clearCookieConsent();
  });
  expect(screen.getByRole("complementary", { name: "Cookie & data privacy" })).toBeInTheDocument();
  expect(document.documentElement.dataset.cookieBanner).toBe("open");
});

test("signed-in users never see the anonymous cookie banner", () => {
  render(<CookieConsentBanner signedIn={true} />);
  expect(screen.queryByRole("complementary", { name: "Cookie & data privacy" })).toBeNull();
  expect(document.documentElement.dataset.cookieBanner).toBeUndefined();
});
