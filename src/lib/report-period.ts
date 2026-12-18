import { isRealDate, shiftDate } from "./dates";

// The period of the Sales Report and Product Sales: a quick range up to today, or any from–to dates.

export const RANGES = [7, 30, 90] as const;
/** The longest period one report covers (one bar per day). */
export const MAX_DAYS = 366;

export type ReportSearch = {
  days?: string;
  from?: string;
  to?: string;
  q?: string;
  product?: string;
};

/** A whole calendar month: this one so far (0), last month (1)… */
export function monthPeriod(today: string, back: number) {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - back);
  const from = d.toISOString().slice(0, 10);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const end = shiftDate(d.toISOString().slice(0, 10), -1);
  return { from, to: end > today ? today : end };
}

/**
 * The period: one of the quick ranges up to today, or any from–to dates (no more than MAX_DAYS).
 * Returns the first and last day and how many days that is.
 */
export function reportPeriod(sp: ReportSearch, today: string) {
  const iso = (d?: string) => (isRealDate(d) ? d : null);
  const preset = RANGES.find((d) => String(d) === sp.days);
  let from = iso(sp.from);
  let to = iso(sp.to) ?? today;
  if (preset || !from) {
    const days = preset ?? 30;
    return {
      from: shiftDate(today, -(days - 1)),
      to: today,
      days,
      preset: days as number | null,
    };
  }
  if (from > to) [from, to] = [to, from];
  if (from < shiftDate(to, -(MAX_DAYS - 1))) from = shiftDate(to, -(MAX_DAYS - 1));
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return { from, to, days, preset: null };
}
