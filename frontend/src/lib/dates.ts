export const MAX_SCHEDULE_DAYS = 90;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Current UTC calendar date as `YYYY-MM-DD`, matching Loan API date validation. */
export function utcTodayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Checks that `value` is a real Gregorian `YYYY-MM-DD` calendar date. */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Parses a `YYYY-MM-DD` calendar date into a UTC midnight `Date` without timezone drift. */
export function parseIsoDateUtc(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Adds whole calendar days to a `YYYY-MM-DD` date in UTC. */
export function addIsoDays(iso: string, days: number): string {
  const base = isValidIsoDate(iso) ? parseIsoDateUtc(iso) : parseIsoDateUtc(utcTodayIso());
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

/** Clamps a candidate start date into `[today, today + MAX_SCHEDULE_DAYS]`. */
export function clampStartDate(iso: unknown, today = utcTodayIso()): string {
  if (!isValidIsoDate(iso)) return today;
  if (iso < today) return today;
  const maxDate = addIsoDays(today, MAX_SCHEDULE_DAYS);
  if (iso > maxDate) return maxDate;
  return iso;
}

/** Clamps a loan period to a whole integer in `1..maxDays` (at least 1). */
export function clampLoanDays(days: unknown, maxDays: number): number {
  const limit = Math.max(1, Number.isInteger(maxDays) ? maxDays : 1);
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1) return 1;
  return Math.min(days, limit);
}

/** True when `startDate` is a valid calendar date strictly after `today` (UTC). */
export function isFutureStartDate(startDate: string, today = utcTodayIso()): boolean {
  return isValidIsoDate(startDate) && startDate > today;
}

/** Formats a `YYYY-MM-DD` calendar date in `en-GB` UTC without local-timezone day shift. */
export function fmtCalendarDate(iso: string, opts?: { includeYear?: boolean }): string {
  if (!isValidIsoDate(iso)) return "—";
  return parseIsoDateUtc(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(opts?.includeYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/**
 * True when `startAt` represents a future-scheduled reservation start (midnight UTC on a
 * calendar date later than `reservedAt`), as opposed to an immediate reservation.
 */
export function isScheduledTimestamp(
  startAt: string | null | undefined,
  reservedAt?: string | null,
): boolean {
  if (!startAt) return false;
  const startMs = Date.parse(startAt);
  if (!Number.isFinite(startMs)) return false;
  const startDt = new Date(startMs);
  const isUtcMidnight =
    startDt.getUTCHours() === 0 &&
    startDt.getUTCMinutes() === 0 &&
    startDt.getUTCSeconds() === 0 &&
    startDt.getUTCMilliseconds() === 0;
  if (!isUtcMidnight) return false;
  if (!reservedAt) return true;
  const reservedMs = Date.parse(reservedAt);
  if (!Number.isFinite(reservedMs)) return true;
  return startDt.toISOString().slice(0, 10) > new Date(reservedMs).toISOString().slice(0, 10);
}

/** Formats the UTC calendar date of an ISO timestamp (or `YYYY-MM-DD` string). */
export function fmtUtcDateFromTimestamp(iso: string): string {
  if (isValidIsoDate(iso)) return fmtCalendarDate(iso, { includeYear: true });
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return fmtCalendarDate(new Date(ms).toISOString().slice(0, 10), { includeYear: true });
}
