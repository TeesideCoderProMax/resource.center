import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { DATA_POLICY_ACK_KEY, POLICY_UPDATED } from "@/lib/privacy";
import { PostAuthPolicyGate } from "./PostAuthPolicyGate";

const refreshMock = vi.fn();
let mockPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ refresh: refreshMock }),
}));

let store: Map<string, string>;

beforeAll(() => {
  if (typeof HTMLDialogElement !== "undefined") {
    HTMLDialogElement.prototype.showModal ??= function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close ??= function close() {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  }
});

beforeEach(() => {
  mockPathname = "/";
  store = new Map();
  refreshMock.mockReset();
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

test("blocks signed-in user without prior acceptance, prevents Esc dismiss, and saves acceptance", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);

  render(
    <PostAuthPolicyGate
      signedIn={true}
      dataPolicyAccepted={false}
      hasPendingPreRegisterConsent={false}
      email="new@campus.test"
    />,
  );

  const dialog = screen.getByRole("dialog", { name: "Accept the data privacy policy to continue" });
  expect(dialog).toHaveAttribute("open");
  expect(within(dialog).getByRole("link", { name: "Sign out" })).toHaveAttribute("href", "/auth/logout");

  const cancelEv = new Event("cancel", { cancelable: true });
  act(() => {
    dialog.dispatchEvent(cancelEv);
  });
  expect(cancelEv.defaultPrevented).toBe(true);
  expect(
    within(dialog).getByText("Accept the data privacy policy or sign out to close this dialog."),
  ).toBeVisible();

  const submitBtn = within(dialog).getByRole("button", { name: "Accept & continue" });
  expect(submitBtn).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox"));
  expect(submitBtn).toBeEnabled();
  fireEvent.click(submitBtn);

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/privacy/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: true }),
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  const saved = JSON.parse(store.get(DATA_POLICY_ACK_KEY) ?? "null") as { version: string } | null;
  expect(saved?.version).toBe(POLICY_UPDATED);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("does not open blocking dialog on /privacy so user can read the full policy", () => {
  mockPathname = "/privacy";
  render(
    <PostAuthPolicyGate
      signedIn={true}
      dataPolicyAccepted={false}
      hasPendingPreRegisterConsent={false}
      email="new@campus.test"
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("auto-promotes pending pre-register consent without showing a blocking modal", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);

  render(
    <PostAuthPolicyGate
      signedIn={true}
      dataPolicyAccepted={false}
      hasPendingPreRegisterConsent={true}
      email="new@campus.test"
    />,
  );

  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/privacy/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "promote" }),
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });
});
