import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BagProvider } from "@/lib/bag";
import { addIsoDays, fmtCalendarDate, utcTodayIso } from "@/lib/dates";
import { DeviceDetail } from "./DeviceDetail";
import type { DeviceModelSummary } from "@/lib/loan";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const ITEM: DeviceModelSummary = {
  id: "dell-latitude-7440",
  name: "Dell Latitude 7440",
  category: "laptop",
  description: "Campus laptop",
  loanDurationDays: 2,
  totalUnits: 2,
  availableUnits: 1,
};

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  });
  return store;
}

describe("DeviceDetail future-date calendar scheduling", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows green status with active Reserve button when selected date has stock", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        modelId: ITEM.id,
        startDate: "2026-12-15",
        endDate: "2026-12-16",
        loanDurationDays: 1,
        available: true,
        availableUnits: 2,
        totalBookableUnits: 2,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DeviceDetail item={ITEM} canAct signInHref={null} />);

    const status = await screen.findByTestId("cal-availability-status");
    await waitFor(() => {
      expect(status.className).toContain("cal-status-ok");
      expect(status.textContent).toContain("Available for");
    });

    const reserveBtn = screen.getByRole("button", { name: /Reserve/i });
    expect(reserveBtn).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: /Notify me when available/i })).toBeNull();
  });

  it("shows red status suggesting other dates, disables Reserve, and activates email subscription when unavailable", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        modelId: ITEM.id,
        startDate: "2026-12-15",
        endDate: "2026-12-16",
        loanDurationDays: 1,
        available: false,
        availableUnits: 0,
        totalBookableUnits: 2,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DeviceDetail item={ITEM} canAct signInHref={null} />);

    const status = await screen.findByTestId("cal-availability-status");
    await waitFor(() => {
      expect(status.className).toContain("cal-status-err");
      expect(status.textContent).toContain("Please check other dates");
    });

    const reserveBtn = screen.getByRole("button", { name: /Reserve/i });
    expect(reserveBtn).toBeDisabled();

    const subBtn = screen.getByRole("button", { name: /Notify me when available/i });
    expect(subBtn).not.toBeDisabled();

    // Clicking another enabled date triggers a new backend availability check
    const dayButtons = screen.getAllByRole("button", { name: /^Select /i }).filter((b) => !(b as HTMLButtonElement).disabled);
    expect(dayButtons.length).toBeGreaterThan(1);
    fireEvent.click(dayButtons[1]);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("preserves chosen future date and 2-day period on direct Reserve and displays start and due dates", async () => {
    const today = utcTodayIso();
    const targetStart = addIsoDays(today, 4);
    const targetDue = addIsoDays(targetStart, 2);
    const targetLabel = `Select ${fmtCalendarDate(targetStart)}`;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/availability")) {
        return new Response(JSON.stringify({
          modelId: ITEM.id,
          startDate: targetStart,
          endDate: targetDue,
          loanDurationDays: 2,
          available: true,
          availableUnits: 2,
          totalBookableUnits: 2,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/api/loan/reservations") && init?.method === "POST") {
        return new Response(JSON.stringify({
          reservationId: "res-1",
          modelId: ITEM.id,
          unitId: "dell-u1",
          status: "RESERVED",
          reservedAt: `${today}T12:00:00Z`,
          startAt: `${targetStart}T00:00:00Z`,
          dueAt: `${targetDue}T00:00:00Z`,
        }), { status: 201, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DeviceDetail item={ITEM} canAct signInHref={null} />);

    fireEvent.change(screen.getByRole("combobox", { name: `Loan period for ${ITEM.name}` }), { target: { value: "2" } });
    if (screen.queryAllByRole("button", { name: targetLabel }).length === 0) {
      fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    }
    fireEvent.click(screen.getAllByRole("button", { name: targetLabel })[0]);

    const status = await screen.findByTestId("cal-availability-status");
    await waitFor(() => expect(status.className).toContain("cal-status-ok"));

    fireEvent.click(screen.getByRole("button", { name: "Reserve" }));

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain(`Loan starts ${fmtCalendarDate(targetStart, { includeYear: true })}`);
    expect(notice.textContent).toContain(`Due back ${fmtCalendarDate(targetDue, { includeYear: true })}`);

    const postCall = fetchMock.mock.calls.find(([u, init]) => String(u).endsWith("/api/loan/reservations") && init?.method === "POST");
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall![1]?.body))).toEqual({
      modelId: ITEM.id,
      loanDurationDays: 2,
      startDate: targetStart,
    });
  });

  it("saves selected date and period into the loan bag, updates on change, and hydrates on return", async () => {
    const store = stubStorage();
    const today = utcTodayIso();
    const targetStart = addIsoDays(today, 4);
    const updatedStart = addIsoDays(today, 5);
    const targetLabel = `Select ${fmtCalendarDate(targetStart)}`;
    const updatedLabel = `Select ${fmtCalendarDate(updatedStart)}`;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        modelId: ITEM.id,
        startDate: targetStart,
        endDate: addIsoDays(targetStart, 2),
        loanDurationDays: 2,
        available: true,
        availableUnits: 2,
        totalBookableUnits: 2,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BagProvider>
        <DeviceDetail item={ITEM} canAct signInHref={null} />
      </BagProvider>,
    );

    fireEvent.change(screen.getByRole("combobox", { name: `Loan period for ${ITEM.name}` }), { target: { value: "2" } });
    if (screen.queryAllByRole("button", { name: targetLabel }).length === 0) {
      fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    }
    fireEvent.click(screen.getAllByRole("button", { name: targetLabel })[0]);

    fireEvent.click(screen.getByRole("button", { name: "Add to loan bag" }));
    expect(screen.getByRole("button", { name: "In loan bag" })).toBeInTheDocument();
    expect(JSON.parse(store.get("loan-bag:v1") ?? "[]")).toEqual([
      { modelId: ITEM.id, loanDurationDays: 2, startDate: targetStart },
    ]);

    // Updating the date or period while already in the bag syncs the saved entry
    if (screen.queryAllByRole("button", { name: updatedLabel }).length === 0) {
      fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    }
    fireEvent.click(screen.getAllByRole("button", { name: updatedLabel })[0]);
    expect(JSON.parse(store.get("loan-bag:v1") ?? "[]")).toEqual([
      { modelId: ITEM.id, loanDurationDays: 2, startDate: updatedStart },
    ]);

    // Returning to the device page restores the saved period and start date from the bag
    cleanup();
    render(
      <BagProvider>
        <DeviceDetail item={ITEM} canAct signInHref={null} />
      </BagProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: `Loan period for ${ITEM.name}` })).toHaveValue("2");
      expect(screen.getByTestId("cal-availability-status")).toHaveTextContent(
        `${fmtCalendarDate(updatedStart)} – ${fmtCalendarDate(addIsoDays(updatedStart, 2))}`,
      );
    });
  });
});
