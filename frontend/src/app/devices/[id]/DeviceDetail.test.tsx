import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("DeviceDetail future-date calendar scheduling", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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
});
