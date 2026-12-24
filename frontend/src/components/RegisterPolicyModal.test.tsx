import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { DATA_POLICY_ACK_KEY, POLICY_UPDATED } from "@/lib/privacy";
import { RegisterTrigger } from "./RegisterPolicyModal";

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

test("opens data policy modal, records pre-register cookie, requires acceptance before continuing, and resets on reopen", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const onProceed = vi.fn();
  render(<RegisterTrigger returnTo="/devices/ipad" onProceed={onProceed} />);

  fireEvent.click(screen.getByRole("button", { name: "Register" }));
  const dialog = screen.getByRole("dialog", { name: "Data privacy policy before registering" });
  expect(dialog).toBeInTheDocument();

  expect(within(dialog).getByText(/Account & Campus Role \(Auth0\)/)).toBeInTheDocument();
  expect(within(dialog).getByText(/Azure PostgreSQL/)).toBeInTheDocument();
  expect(within(dialog).getByText(/Azure Cosmos DB & Resend/)).toBeInTheDocument();
  expect(within(dialog).getByText(/HttpOnly cookies/)).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Read full Cookie & Data Privacy Policy" })).toHaveAttribute(
    "href",
    "/privacy",
  );

  const continueBtn = within(dialog).getByRole("button", { name: "Accept & continue to registration" });
  const checkbox = within(dialog).getByRole("checkbox");
  expect(continueBtn).toBeDisabled();

  // Closing and reopening clears the checked state.
  fireEvent.click(checkbox);
  expect(continueBtn).toBeEnabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Register" }));
  const reopened = screen.getByRole("dialog", { name: "Data privacy policy before registering" });
  const reopenedCheckbox = within(reopened).getByRole("checkbox");
  const reopenedContinue = within(reopened).getByRole("button", { name: "Accept & continue to registration" });
  expect(reopenedCheckbox).not.toBeChecked();
  expect(reopenedContinue).toBeDisabled();

  fireEvent.click(reopenedCheckbox);
  fireEvent.click(reopenedContinue);

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/privacy/pre-register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accepted: true }),
    });
    expect(onProceed).toHaveBeenCalledWith("/auth/login?screen_hint=signup&returnTo=%2Fdevices%2Fipad");
  });
  const ack = JSON.parse(store.get(DATA_POLICY_ACK_KEY) ?? "null") as { version: string; acceptedAt: string } | null;
  expect(ack?.version).toBe(POLICY_UPDATED);
  expect(ack?.acceptedAt).toBeTruthy();
});
