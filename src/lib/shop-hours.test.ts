import { describe, expect, it } from "vitest";
import {
  fromGoogleHours,
  fromGoogleWeek,
  isAlwaysOpen,
  isoWeekday,
  mainSpan,
  nameMatch,
  openingOn,
  parkingFromGoogle,
  pickPlace,
  type ShopHoursInfo,
  stopWindow,
  windowFromOpening,
} from "./shop-hours";

const RULES = { closeBufferMin: 30, beforeOpenMin: 0 };
const h = (hh: number, mm = 0) => hh * 60 + mm;

// Google: 0 = Sunday. A cafe open 7am–3pm Mon–Fri, 8am–1pm Saturday, closed Sunday.
const cafe = {
  periods: [1, 2, 3, 4, 5]
    .map((d) => ({ open: { day: d, hour: 7, minute: 0 }, close: { day: d, hour: 15, minute: 0 } }))
    .concat([{ open: { day: 6, hour: 8, minute: 0 }, close: { day: 6, hour: 13, minute: 0 } }]),
};

describe("weekdays", () => {
  it("counts Monday as 1 and Sunday as 7", () => {
    expect(isoWeekday("2026-12-14")).toBe(1);
    expect(isoWeekday("2026-12-20")).toBe(7);
  });
});

describe("Google hours", () => {
  it("reads the weekly periods with ISO weekdays", () => {
    const p = fromGoogleHours(cafe)!;
    expect(p).toHaveLength(6);
    expect(p[0]).toEqual({ day: 1, open: h(7), close: h(15) });
    expect(p.at(-1)).toEqual({ day: 6, open: h(8), close: h(13) });
  });

  it("keeps a span past midnight on the day it opens", () => {
    const p = fromGoogleHours({ periods: [{ open: { day: 5, hour: 17 }, close: { day: 6, hour: 2 } }] })!;
    expect(p).toEqual([{ day: 5, open: h(17), close: 1440 + h(2) }]);
  });

  it("knows a shop open around the clock", () => {
    expect(isAlwaysOpen({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })).toBe(true);
    expect(isAlwaysOpen(cafe)).toBe(false);
  });

  it("reads the coming week by date, a missing date being closed", () => {
    const week = fromGoogleWeek(
      {
        periods: [
          { open: { day: 1, hour: 7, date: { year: 2026, month: 12, day: 21 } }, close: { day: 1, hour: 15, date: { year: 2026, month: 12, day: 21 } } },
          { open: { day: 2, hour: 9, date: { year: 2026, month: 12, day: 22 } }, close: { day: 2, hour: 12, date: { year: 2026, month: 12, day: 22 } } },
        ],
      },
      "2026-12-21",
    )!;
    expect(week.days["2026-12-21"]).toEqual([{ open: h(7), close: h(15) }]);
    expect(week.days["2026-12-22"]).toEqual([{ open: h(9), close: h(12) }]);
  });

  it("lists only the parking Google says yes to", () => {
    expect(parkingFromGoogle({ freeStreetParking: true, paidParkingLot: false })).toEqual(["freeStreetParking"]);
    expect(parkingFromGoogle(undefined)).toBeNull();
  });
});

describe("the span to aim for", () => {
  it("joins spans with a short break and keeps the morning when the break is long", () => {
    expect(mainSpan([{ open: h(11), close: h(14) }, { open: h(14, 30), close: h(21) }])).toEqual({ open: h(11), close: h(21) });
    expect(mainSpan([{ open: h(17), close: h(22) }, { open: h(11), close: h(14, 30) }])).toEqual({ open: h(11), close: h(14, 30) });
    expect(mainSpan([])).toBeNull();
  });
});

describe("opening on a date", () => {
  const info: ShopHoursInfo = { hoursSource: "google", hours: fromGoogleHours(cafe), hoursWeek: null };

  it("uses the weekly hours", () => {
    expect(openingOn(info, "2026-12-14")).toEqual({ kind: "open", open: h(7), close: h(15) });
    expect(openingOn(info, "2026-12-19")).toEqual({ kind: "open", open: h(8), close: h(13) });
    expect(openingOn(info, "2026-12-20")).toEqual({ kind: "closed" });
  });

  it("uses Google's week for dates it covers (a holiday closure)", () => {
    const withWeek: ShopHoursInfo = { ...info, hoursWeek: { from: "2026-12-21", days: { "2026-12-21": [{ open: h(7), close: h(12) }] } } };
    expect(openingOn(withWeek, "2026-12-21")).toEqual({ kind: "open", open: h(7), close: h(12) });
    // Christmas Day isn't in the week's days: closed, though it's a Friday.
    expect(openingOn(withWeek, "2026-12-25")).toEqual({ kind: "closed" });
    // Past the week: the usual hours again.
    expect(openingOn(withWeek, "2026-12-28")).toEqual({ kind: "open", open: h(7), close: h(15) });
  });

  it("ignores Google's week when staff set the hours", () => {
    const manual: ShopHoursInfo = { hoursSource: "manual", hours: [{ day: 5, open: h(6), close: h(10) }], hoursWeek: { from: "2026-12-21", days: {} } };
    expect(openingOn(manual, "2026-12-25")).toEqual({ kind: "open", open: h(6), close: h(10) });
  });

  it("knows nothing when off, unknown or open all day", () => {
    expect(openingOn({ ...info, hoursSource: "off" }, "2026-12-14")).toEqual({ kind: "unknown" });
    expect(openingOn({ hoursSource: "google", hours: null, hoursWeek: null }, "2026-12-14")).toEqual({ kind: "unknown" });
    expect(openingOn({ ...info, alwaysOpen: true }, "2026-12-14")).toEqual({ kind: "unknown" });
  });
});

describe("the stop's window", () => {
  it("arrives by half an hour before closing", () => {
    expect(windowFromOpening({ open: h(7), close: h(15) }, RULES)).toEqual({ start: h(7), end: h(14, 30) });
    expect(windowFromOpening({ open: h(7), close: h(15) }, { closeBufferMin: 15, beforeOpenMin: 60 })).toEqual({ start: h(6), end: h(14, 45) });
  });

  it("never ends before it starts", () => {
    expect(windowFromOpening({ open: h(10), close: h(10, 20) }, RULES)).toEqual({ start: h(10), end: h(10) });
  });

  const none = { windowStartMin: null, windowEndMin: null, shopOpenMin: null, shopCloseMin: null };

  it("has no limits with nothing known", () => {
    expect(stopWindow(none, RULES)).toEqual({ twStart: null, twEnd: null });
  });

  it("takes the shop's hours", () => {
    expect(stopWindow({ ...none, shopOpenMin: h(7), shopCloseMin: h(14) }, RULES)).toEqual({ twStart: h(7) * 60, twEnd: h(13, 30) * 60 });
  });

  it("narrows the order's own window to the shop's hours", () => {
    expect(stopWindow({ windowStartMin: h(9), windowEndMin: h(17), shopOpenMin: h(7), shopCloseMin: h(14) }, RULES)).toEqual({ twStart: h(9) * 60, twEnd: h(13, 30) * 60 });
  });

  it("keeps the order's window when it doesn't overlap the hours", () => {
    expect(stopWindow({ windowStartMin: h(5), windowEndMin: h(6), shopOpenMin: h(7), shopCloseMin: h(14) }, RULES)).toEqual({ twStart: h(5) * 60, twEnd: h(6) * 60 });
  });
});

describe("finding the shop on Google", () => {
  it("matches names loosely", () => {
    expect(nameMatch("Chatime Chatswood", "Chatime - Chatswood Interchange")).toBeGreaterThanOrEqual(0.5);
    expect(nameMatch("Gong Cha", "Coco Fresh Tea & Juice")).toBe(0);
    expect(nameMatch("一点点奶茶", "一点点 1Diandian")).toBeGreaterThanOrEqual(0.5);
  });

  const shop = { name: "Sushi Hub Parramatta", lat: -33.8148, lng: 151.0017 };

  it("takes the listing with the name at the address", () => {
    const pick = pickPlace(shop, [
      { id: "a", name: "Subway", address: "", lat: -33.8148, lng: 151.0017 },
      { id: "b", name: "Sushi Hub", address: "", lat: -33.8149, lng: 151.0018 },
    ]);
    expect(pick?.id).toBe("b");
  });

  it("won't take the same name far away (another branch)", () => {
    expect(pickPlace(shop, [{ id: "c", name: "Sushi Hub", address: "", lat: -33.87, lng: 151.21 }])).toBeNull();
  });

  it("won't take a neighbour with another name", () => {
    expect(pickPlace(shop, [{ id: "d", name: "Boost Juice", address: "", lat: -33.8148, lng: 151.0017 }])).toBeNull();
  });

  it("won't choose between two branches when the shop has no location", () => {
    const list = [
      { id: "e", name: "Sushi Hub", address: "", lat: -33.8, lng: 151.0 },
      { id: "f", name: "Sushi Hub", address: "", lat: -33.9, lng: 151.2 },
    ];
    expect(pickPlace({ name: "Sushi Hub", lat: null, lng: null }, list)).toBeNull();
  });
});
