import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { DB } from "../db";
import { customers, orders } from "../db/schema";
import {
  fromGoogleHours,
  fromGoogleWeek,
  type GoogleHours,
  isAlwaysOpen,
  openingOn,
  parkingFromGoogle,
  pickPlace,
  type PlaceCandidate,
} from "../shop-hours";

// A shop's opening hours and parking from its Google Maps listing (Places API, New). The key is
// GOOGLE_MAPS_API_KEY with "Places API (New)" turned on. Nothing here ever stops a plan: without
// a key, or when Google doesn't answer, shops keep the hours they have.

const FIELDS = ["id", "displayName", "formattedAddress", "location", "regularOpeningHours", "currentOpeningHours", "parkingOptions", "googleMapsUri", "businessStatus"];

type GPlace = {
  id: string;
  displayName?: { text: string };
  formattedAddress?: string;
  location?: { latitude: number; longitude: number };
  regularOpeningHours?: GoogleHours;
  currentOpeningHours?: GoogleHours;
  parkingOptions?: Record<string, boolean>;
  googleMapsUri?: string;
  businessStatus?: string;
};

/** Google refused (key missing, API not on, out of quota): said once to the person planning. */
export class GoogleUnavailable extends Error {}

/** Hours are looked up again after this long (Google's week of holiday hours lasts seven days). */
export const REFRESH_AFTER_MS = 6 * 24 * 3600 * 1000;

const key = () => process.env.GOOGLE_MAPS_API_KEY || null;

export const googleConfigured = () => !!key();

async function google<T>(url: string, init: { method?: string; body?: unknown; mask: string }): Promise<T> {
  const k = key();
  if (!k) throw new GoogleUnavailable("GOOGLE_MAPS_API_KEY isn't set.");
  const res = await fetch(url, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": k, "X-Goog-FieldMask": init.mask },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 403 || res.status === 429 || res.status === 401) {
    const msg = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    throw new GoogleUnavailable(msg ?? `Google Places answered ${res.status}.`);
  }
  if (res.status === 404) return null as T;
  if (!res.ok) throw new Error(`Google Places ${res.status}`);
  return (await res.json()) as T;
}

/** Up to five listings for the text, near the shop when we know where it is. */
export async function searchPlaces(text: string, near: { lat: number; lng: number } | null): Promise<GPlace[]> {
  const body = {
    textQuery: text.slice(0, 200),
    regionCode: "au",
    languageCode: "en-AU",
    pageSize: 5,
    ...(near && { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 2000 } } }),
  };
  const r = await google<{ places?: GPlace[] }>("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    body,
    mask: FIELDS.map((f) => `places.${f}`).join(","),
  });
  return r?.places ?? [];
}

async function placeById(placeId: string): Promise<GPlace | null> {
  if (!/^[\w-]{10,300}$/.test(placeId)) return null;
  return google<GPlace | null>(`https://places.googleapis.com/v1/places/${placeId}?languageCode=en-AU&regionCode=au`, { mask: FIELDS.join(",") });
}

export const asCandidate = (p: GPlace): PlaceCandidate => ({
  id: p.id,
  name: p.displayName?.text ?? "",
  address: (p.formattedAddress ?? "").replace(/, Australia$/, ""),
  lat: p.location?.latitude ?? null,
  lng: p.location?.longitude ?? null,
});

/** The listing's details as the customer's columns. Hours only when the customer follows Google. */
function placeColumns(p: GPlace, today: string, followGoogle: boolean) {
  return {
    placeId: p.id,
    placeName: p.displayName?.text ?? null,
    mapsUrl: p.googleMapsUri ?? null,
    businessStatus: p.businessStatus ?? null,
    parking: parkingFromGoogle(p.parkingOptions),
    hoursCheckedAt: new Date(),
    ...(followGoogle && {
      hours: fromGoogleHours(p.regularOpeningHours),
      hoursWeek: fromGoogleWeek(p.currentOpeningHours, today),
      alwaysOpen: isAlwaysOpen(p.regularOpeningHours),
    }),
  };
}

type ShopRow = Pick<typeof customers.$inferSelect, "id" | "name" | "address" | "lat" | "lng" | "placeId" | "hoursSource">;

/**
 * Looks the shop up on Google and saves what it finds. With a listing already linked it's read
 * again; otherwise the shop's name and address are searched and a listing is only taken when it's
 * clearly this shop. Returns whether a listing is linked now.
 */
export async function lookUpShop(db: DB, shop: ShopRow, today: string): Promise<"found" | "not_found"> {
  const follow = shop.hoursSource === "google";
  let place = shop.placeId ? await placeById(shop.placeId) : null;
  if (!place) {
    const near = shop.lat !== null && shop.lng !== null ? { lat: shop.lat, lng: shop.lng } : null;
    const list = await searchPlaces([shop.name, shop.address].filter(Boolean).join(", "), near);
    const pick = pickPlace({ name: shop.name, lat: shop.lat, lng: shop.lng }, list.map(asCandidate));
    place = pick ? (list.find((p) => p.id === pick.id) ?? null) : null;
  }
  if (!place) {
    await db.update(customers).set({ hoursCheckedAt: new Date(), placeId: null }).where(eq(customers.id, shop.id));
    return "not_found";
  }
  await db.update(customers).set(placeColumns(place, today, follow)).where(eq(customers.id, shop.id));
  return "found";
}

/** Links a listing staff chose and takes its hours (and starts following Google for them). */
export async function linkPlace(db: DB, customerId: string, placeId: string, today: string) {
  const place = await placeById(placeId);
  if (!place) return false;
  await db
    .update(customers)
    .set({ ...placeColumns(place, today, true), hoursSource: "google" })
    .where(eq(customers.id, customerId));
  return true;
}

export type HoursCheck = { checked: number; found: number; notFound: number; problem: string | null };

/**
 * Before a day is planned: shops on that day following Google whose hours are older than a few
 * days (or never looked up) are looked up, a few at a time, then every order of the day gets its
 * shop's hours for that date.
 */
export async function prepareShopHours(db: DB, date: string, today: string): Promise<HoursCheck> {
  const result: HoursCheck = { checked: 0, found: 0, notFound: 0, problem: null };
  const day = await db
    .selectDistinct({ customerId: orders.customerId })
    .from(orders)
    .where(and(eq(orders.deliveryDate, date), inArray(orders.status, ["pending", "planned", "dispatched"]), isNotNull(orders.customerId)));
  const ids = day.map((d) => d.customerId!).filter(Boolean);
  if (ids.length && googleConfigured()) {
    const stale = new Date(Date.now() - REFRESH_AFTER_MS);
    const due = await db
      .select({ id: customers.id, name: customers.name, address: customers.address, lat: customers.lat, lng: customers.lng, placeId: customers.placeId, hoursSource: customers.hoursSource })
      .from(customers)
      .where(
        and(
          inArray(customers.id, ids),
          eq(customers.hoursSource, "google"),
          sql`(${customers.hoursCheckedAt} is null or ${customers.hoursCheckedAt} < ${stale.toISOString()}::timestamptz)`,
        ),
      )
      .limit(80);
    // A few at a time; the first refusal (no API, no quota) stops the rest and is reported once.
    const queue = [...due];
    const worker = async () => {
      while (queue.length && !result.problem) {
        const shop = queue.shift()!;
        try {
          const r = await lookUpShop(db, shop, today);
          result.checked++;
          if (r === "found") result.found++;
          else result.notFound++;
        } catch (err) {
          if (err instanceof GoogleUnavailable) result.problem = err.message;
          else console.warn(`[shop-hours] ${shop.name}: ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  }
  await stampDayHours(db, date);
  return result;
}

/** Copies each shop's hours on `date` onto that day's orders (what the planner and driver use). */
export async function stampDayHours(db: DB, date: string) {
  const rows = await db
    .select({
      id: orders.id,
      open: orders.shopOpenMin,
      close: orders.shopCloseMin,
      closed: orders.shopClosed,
      hoursSource: customers.hoursSource,
      hours: customers.hours,
      hoursWeek: customers.hoursWeek,
      alwaysOpen: customers.alwaysOpen,
    })
    .from(orders)
    .leftJoin(customers, eq(customers.id, orders.customerId))
    .where(and(eq(orders.deliveryDate, date), inArray(orders.status, ["pending", "planned", "dispatched"])));
  const changes = rows
    .map((r) => {
      const day = r.hoursSource ? openingOn({ hoursSource: r.hoursSource, hours: r.hours, hoursWeek: r.hoursWeek, alwaysOpen: r.alwaysOpen ?? false }, date) : ({ kind: "unknown" } as const);
      const next = day.kind === "open" ? { open: day.open, close: day.close, closed: false } : { open: null, close: null, closed: day.kind === "closed" };
      return { id: r.id, ...next, same: next.open === r.open && next.close === r.close && next.closed === r.closed };
    })
    .filter((c) => !c.same)
    .map(({ same: _same, ...c }) => c);
  if (!changes.length) return;
  await db.execute(sql`
    update orders o set shop_open_min = v.open, shop_close_min = v.close, shop_closed = v.closed
    from jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) as v(id uuid, open int, close int, closed boolean)
    where o.id = v.id`);
}
