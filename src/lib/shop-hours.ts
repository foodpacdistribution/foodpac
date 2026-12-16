// When a shop can take a delivery, from its opening hours (Google Maps or set by staff), and how
// that becomes the stop's time window in the route planner. Pure: no database, no network.

/** One opening span: ISO weekday it opens (1 = Monday), minutes after midnight. `close` may pass 1440 (after midnight). */
export type HoursPeriod = { day: number; open: number; close: number };

/** Google's own hours for the coming week (holidays included): date → spans, missing date = closed. */
export type HoursWeek = { from: string; days: Record<string, { open: number; close: number }[]> };

/** google = Google Maps hours (refreshed); manual = typed by staff (kept); off = deliver any time. */
export type HoursSource = "google" | "manual" | "off";

export type ShopHoursInfo = {
  hoursSource: HoursSource;
  /** null = not known. [] = known, never open. */
  hours: HoursPeriod[] | null;
  hoursWeek: HoursWeek | null;
  /** Open around the clock (Google says so). */
  alwaysOpen?: boolean;
};

/** The shop's hours on one day: `closed`, open with a span, or nothing known. */
export type DayOpening = { kind: "unknown" } | { kind: "closed" } | { kind: "open"; open: number; close: number };

/** Rules from Settings: how close to closing time a delivery may arrive, and how early before opening. */
export type WindowRules = { closeBufferMin: number; beforeOpenMin: number };

/** Two spans with a gap this short count as one (a short break): the van can still come in between. */
const MERGE_GAP_MIN = 60;

const DAY_MIN = 1440;

/** ISO weekday (1 = Monday … 7 = Sunday) of a YYYY-MM-DD date. */
export function isoWeekday(date: string) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The span the van should aim for out of a day's spans: the first one, joined with the next when
 * the break between them is short. A lunch break of hours (11–2:30, 5–10) keeps the morning span.
 */
export function mainSpan(spans: { open: number; close: number }[]): { open: number; close: number } | null {
  const sorted = spans.filter((s) => s.close > s.open).sort((a, b) => a.open - b.open);
  if (!sorted.length) return null;
  const { open } = sorted[0];
  let { close } = sorted[0];
  for (const s of sorted.slice(1)) {
    if (s.open - close > MERGE_GAP_MIN) break;
    close = Math.max(close, s.close);
  }
  return { open, close: Math.min(close, DAY_MIN) };
}

/** The shop's opening on `date`: Google's week when it covers that date (public holidays), else the usual weekly hours. */
export function openingOn(info: ShopHoursInfo, date: string): DayOpening {
  if (info.hoursSource === "off") return { kind: "unknown" };
  if (info.alwaysOpen && info.hoursSource === "google") return { kind: "unknown" };
  const week = info.hoursSource === "google" ? info.hoursWeek : null;
  if (week && date >= week.from && date <= addDays(week.from, 6)) {
    const span = mainSpan(week.days[date] ?? []);
    return span ? { kind: "open", ...span } : { kind: "closed" };
  }
  if (!info.hours) return { kind: "unknown" };
  const wd = isoWeekday(date);
  const span = mainSpan(info.hours.filter((p) => p.day === wd));
  return span ? { kind: "open", ...span } : { kind: "closed" };
}

/** Minutes: arrive no earlier than this and no later than that, from the shop's hours. null = no limit. */
export function windowFromOpening(o: { open: number | null; close: number | null }, rules: WindowRules) {
  const start = o.open === null ? null : Math.max(0, o.open - rules.beforeOpenMin);
  let end = o.close === null ? null : o.close - rules.closeBufferMin;
  // A very short day: never a window that closes before it opens.
  if (start !== null && end !== null && end < start) end = start;
  return { start, end };
}

/** What an order carries for the planner: its own window and the shop's hours that day. */
export type WindowFields = {
  windowStartMin: number | null;
  windowEndMin: number | null;
  shopOpenMin: number | null;
  shopCloseMin: number | null;
};

/**
 * The stop's time window for the solver, in seconds. A window typed on the order is the one that
 * counts; within it the shop's hours narrow it further. When the two don't overlap the typed
 * window wins (someone arranged it with the shop).
 */
export function stopWindow(o: WindowFields, rules: WindowRules): { twStart: number | null; twEnd: number | null } {
  const shop = windowFromOpening({ open: o.shopOpenMin, close: o.shopCloseMin }, rules);
  let start = o.windowStartMin;
  let end = o.windowEndMin;
  const s2 = shop.start === null ? start : start === null ? shop.start : Math.max(start, shop.start);
  const e2 = shop.end === null ? end : end === null ? shop.end : Math.min(end, shop.end);
  if (s2 === null || e2 === null || s2 <= e2) {
    start = s2;
    end = e2;
  }
  return { twStart: start === null ? null : start * 60, twEnd: end === null ? null : end * 60 };
}

/** Rules from the settings row (old rows without the columns get the defaults). */
export function windowRules(s: { closeBufferMin?: number | null; beforeOpenMin?: number | null }): WindowRules {
  return { closeBufferMin: s.closeBufferMin ?? 30, beforeOpenMin: s.beforeOpenMin ?? 0 };
}

// ---------------------------------------------------------------------------
// Google Places (New) → our shapes
// ---------------------------------------------------------------------------

type GPoint = { day?: number; hour?: number; minute?: number; date?: { year: number; month: number; day: number } };
export type GoogleHours = { periods?: { open?: GPoint; close?: GPoint }[] };

const gIso = (googleDay: number) => (googleDay === 0 ? 7 : googleDay);
const minOf = (p: GPoint) => (p.hour ?? 0) * 60 + (p.minute ?? 0);

/** Open around the clock: Google sends one span opening Sunday 00:00 with no close. */
export function isAlwaysOpen(h: GoogleHours | undefined) {
  const p = h?.periods ?? [];
  return p.length === 1 && !!p[0].open && !p[0].close && minOf(p[0].open) === 0;
}

/** Google's weekly periods as ours. Spans past midnight keep counting from the day they open. */
export function fromGoogleHours(h: GoogleHours | undefined): HoursPeriod[] | null {
  if (!h?.periods) return null;
  const out: HoursPeriod[] = [];
  for (const p of h.periods) {
    if (!p.open || p.open.day === undefined) continue;
    const open = minOf(p.open);
    let close = DAY_MIN;
    if (p.close && p.close.day !== undefined) {
      const days = (p.close.day - p.open.day + 7) % 7;
      close = days * DAY_MIN + minOf(p.close);
      if (close <= open) close += 7 * DAY_MIN; // closes a week later: treat as all day
      close = Math.min(close, 2 * DAY_MIN);
    }
    out.push({ day: gIso(p.open.day), open, close });
  }
  return out.sort((a, b) => a.day - b.day || a.open - b.open);
}

const ymd = (d: { year: number; month: number; day: number }) => `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

/** Google's "current" hours (the next 7 days, holidays included), from `today`. */
export function fromGoogleWeek(h: GoogleHours | undefined, today: string): HoursWeek | null {
  if (!h?.periods) return null;
  const days: HoursWeek["days"] = {};
  for (const p of h.periods) {
    if (!p.open?.date) continue;
    const date = ymd(p.open.date);
    const open = minOf(p.open);
    let close = DAY_MIN;
    if (p.close?.date) {
      const closeDate = ymd(p.close.date);
      const gap = Math.round((Date.parse(`${closeDate}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
      close = Math.min(2 * DAY_MIN, gap * DAY_MIN + minOf(p.close));
    }
    (days[date] ??= []).push({ open, close });
  }
  return { from: today, days };
}

/** Plain words for a set of Google parking options (only those it says yes to). */
export const PARKING_LABEL: Record<string, string> = {
  freeStreetParking: "Free street parking",
  paidStreetParking: "Paid street parking",
  freeParkingLot: "Free car park",
  paidParkingLot: "Paid car park",
  freeGarageParking: "Free parking garage",
  paidGarageParking: "Paid parking garage",
  valetParking: "Valet parking",
};

export function parkingFromGoogle(p: Record<string, boolean | undefined> | undefined): string[] | null {
  if (!p) return null;
  return Object.keys(PARKING_LABEL).filter((k) => p[k] === true);
}

// ---------------------------------------------------------------------------
// Which Google listing is this shop?
// ---------------------------------------------------------------------------

export type PlaceCandidate = { id: string; name: string; address: string; lat: number | null; lng: number | null };

const STOP_WORDS = new Set(["the", "and", "pty", "ltd", "co", "cafe", "café", "restaurant", "shop", "store", "kitchen", "bar", "&"]);
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !STOP_WORDS.has(w));

/** 0–1: how much of the shorter name's words are in the other one (CJK compared by characters). */
export function nameMatch(a: string, b: string) {
  const cjk = /[㐀-鿿]/;
  if (cjk.test(a) && cjk.test(b)) {
    const ca = new Set([...a].filter((c) => cjk.test(c)));
    const cb = new Set([...b].filter((c) => cjk.test(c)));
    const shared = [...ca].filter((c) => cb.has(c)).length;
    return shared / Math.max(1, Math.min(ca.size, cb.size));
  }
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (!wa.size || !wb.size) return 0;
  const shared = [...wa].filter((w) => wb.has(w) || [...wb].some((x) => x.length >= 4 && w.length >= 4 && (x.startsWith(w) || w.startsWith(x)))).length;
  return shared / Math.min(wa.size, wb.size);
}

function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Furthest a listing may be from where we have the shop and still be it. */
export const MATCH_RADIUS_M = 300;

/**
 * The listing that is this shop, or null when none is clearly it (staff then pick one). The name
 * has to match; with a known location the listing also has to be close to it. Never a guess:
 * a wrong match would give the van another shop's hours.
 */
export function pickPlace(shop: { name: string; lat: number | null; lng: number | null }, list: PlaceCandidate[]): PlaceCandidate | null {
  const scored = list
    .map((c) => {
      const dist = shop.lat !== null && shop.lng !== null && c.lat !== null && c.lng !== null ? metres({ lat: shop.lat, lng: shop.lng }, { lat: c.lat, lng: c.lng }) : null;
      return { c, score: nameMatch(shop.name, c.name), dist };
    })
    .filter((x) => x.score >= 0.5 && (x.dist === null || x.dist <= MATCH_RADIUS_M))
    .sort((a, b) => b.score - a.score || (a.dist ?? 0) - (b.dist ?? 0));
  if (!scored.length) return null;
  // Two equally good names (a chain's two branches) with no location to tell them apart: don't pick.
  if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].dist === null) return null;
  return scored[0].c;
}

/** Distance in metres between two points (for the "are you at the right shop" check). */
export const distanceM = metres;
