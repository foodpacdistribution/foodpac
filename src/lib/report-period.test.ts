import { describe, expect, it } from "vitest";
import { MAX_DAYS, monthPeriod, reportPeriod } from "./report-period";

const today = "2026-12-06";

describe("the sales report's period", () => {
  it("is the last 30 days by default, or a quick range", () => {
    expect(reportPeriod({}, today)).toEqual({
      from: "2026-11-07",
      to: today,
      days: 30,
      preset: 30,
    });
    expect(reportPeriod({ days: "7" }, today)).toEqual({
      from: "2026-11-30",
      to: today,
      days: 7,
      preset: 7,
    });
    // A quick range wins over dates left in the address.
    expect(reportPeriod({ days: "90", from: "2026-01-01" }, today).preset).toBe(90);
  });

  it("takes any from–to dates, either way round", () => {
    expect(reportPeriod({ from: "2026-10-01", to: "2026-10-31" }, today)).toEqual({ from: "2026-10-01", to: "2026-10-31", days: 31, preset: null });
    expect(reportPeriod({ from: "2026-10-31", to: "2026-10-01" }, today)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", days: 31 });
    // No end: up to today.
    expect(reportPeriod({ from: "2026-12-01" }, today)).toEqual({
      from: "2026-12-01",
      to: today,
      days: 6,
      preset: null,
    });
    expect(reportPeriod({ from: "2026-12-06", to: "2026-12-06" }, today).days).toBe(1);
  });

  it("ignores dates that aren't dates and keeps to a year", () => {
    expect(reportPeriod({ from: "yesterday" }, today).preset).toBe(30);
    expect(reportPeriod({ from: "2026-02-31" }, today).preset).toBe(30);
    expect(reportPeriod({ from: "2020-01-01", to: "2026-12-06" }, today)).toMatchObject({ from: "2025-12-06", days: MAX_DAYS });
  });
});

describe("calendar months", () => {
  it("is this month so far, or a whole earlier one", () => {
    expect(monthPeriod(today, 0)).toEqual({ from: "2026-12-01", to: today });
    expect(monthPeriod(today, 1)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(monthPeriod("2026-03-31", 1)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthPeriod("2027-01-15", 1)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});
