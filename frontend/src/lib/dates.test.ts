import { describe, expect, test } from "vitest";
import {
  addIsoDays,
  clampLoanDays,
  clampStartDate,
  fmtCalendarDate,
  fmtUtcDateFromTimestamp,
  isFutureStartDate,
  isScheduledTimestamp,
  isValidIsoDate,
  MAX_SCHEDULE_DAYS,
  utcTodayIso,
} from "./dates";

describe("calendar date helpers", () => {
  test("utcTodayIso reads the UTC calendar day", () => {
    expect(utcTodayIso(new Date("2026-12-18T23:50:00Z"))).toBe("2026-12-18");
    expect(utcTodayIso(new Date("2026-12-19T00:05:00Z"))).toBe("2026-12-19");
  });

  test("isValidIsoDate rejects malformed and impossible calendar dates", () => {
    expect(isValidIsoDate("2026-12-22")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2026-02-29")).toBe(false);
    expect(isValidIsoDate("2026-02-31")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("22-12-2026")).toBe(false);
    expect(isValidIsoDate(null)).toBe(false);
  });

  test("addIsoDays handles month, year, and leap-day boundaries in UTC", () => {
    expect(addIsoDays("2026-12-22", 2)).toBe("2026-12-24");
    expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addIsoDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addIsoDays("2026-02-28", 1)).toBe("2026-03-01");
  });

  test("clampStartDate clamps missing, past, invalid, and far-future dates", () => {
    const today = "2026-12-18";
    expect(clampStartDate(undefined, today)).toBe(today);
    expect(clampStartDate("not-a-date", today)).toBe(today);
    expect(clampStartDate("2026-12-17", today)).toBe(today);
    expect(clampStartDate("2026-12-22", today)).toBe("2026-12-22");
    const maxDate = addIsoDays(today, MAX_SCHEDULE_DAYS);
    expect(clampStartDate("2027-06-01", today)).toBe(maxDate);
  });

  test("clampLoanDays bounds integer days between 1 and maxDays", () => {
    expect(clampLoanDays(2, 2)).toBe(2);
    expect(clampLoanDays(5, 2)).toBe(2);
    expect(clampLoanDays(0, 2)).toBe(1);
    expect(clampLoanDays(1.5, 2)).toBe(1);
    expect(clampLoanDays(undefined, 2)).toBe(1);
  });

  test("isFutureStartDate distinguishes today from future dates", () => {
    expect(isFutureStartDate("2026-12-18", "2026-12-18")).toBe(false);
    expect(isFutureStartDate("2026-12-19", "2026-12-18")).toBe(true);
    expect(isFutureStartDate("invalid", "2026-12-18")).toBe(false);
  });

  test("fmtCalendarDate and fmtUtcDateFromTimestamp format UTC dates consistently", () => {
    expect(fmtCalendarDate("2026-12-22")).toBe("22 Dec");
    expect(fmtCalendarDate("2026-12-22", { includeYear: true })).toBe("22 Dec 2026");
    expect(fmtUtcDateFromTimestamp("2026-12-24T00:00:00Z")).toBe("24 Dec 2026");
    expect(fmtUtcDateFromTimestamp("2026-12-22T00:00:00+00:00")).toBe("22 Dec 2026");
  });

  test("isScheduledTimestamp identifies future UTC-midnight starts", () => {
    expect(isScheduledTimestamp("2026-12-22T00:00:00Z", "2026-12-18T16:36:05Z")).toBe(true);
    expect(isScheduledTimestamp("2026-12-19T00:00:00Z", "2026-12-18T23:59:30Z")).toBe(true);
    expect(isScheduledTimestamp("2026-12-18T16:36:05Z", "2026-12-18T16:36:05Z")).toBe(false);
    expect(isScheduledTimestamp("2026-12-18T00:00:00Z", "2026-12-18T00:00:00Z")).toBe(false);
    expect(isScheduledTimestamp(undefined, "2026-12-18T16:36:05Z")).toBe(false);
  });
});
