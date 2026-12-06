import { isRealDate, shiftDate } from "./dates";

// The Sales Report's period: a quick range up to today, or any from–to dates.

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
