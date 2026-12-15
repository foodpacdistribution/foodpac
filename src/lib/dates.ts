// Calendar-date helpers for "YYYY-MM-DD" strings (no timezone involved).

/** Short weekday names by ISO number − 1 (0 = Monday), as the delivery-day pickers show them. */
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** A real "YYYY-MM-DD" day: "2026-02-31" isn't one, though Date would roll it over into March. */
export const isRealDate = (d: string | null | undefined): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

export function shiftDate(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO weekday of a "YYYY-MM-DD" day: 1 = Monday … 7 = Sunday. */
export const isoWeekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** The Monday of the week a day is in. */
export const mondayOf = (date: string) => shiftDate(date, 1 - isoWeekday(date));

export function prettyDate(date: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", year: "numeric" }) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-AU", { ...opts, timeZone: "UTC" });
}
