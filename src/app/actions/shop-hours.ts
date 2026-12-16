"use server";

import { and, eq, gte, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, PIPELINE } from "@/lib/auth/dal";
import { getDb, type DB } from "@/lib/db";
import { customers, orders } from "@/lib/db/schema";
import { asCandidate, googleConfigured, GoogleUnavailable, linkPlace, lookUpShop, searchPlaces, stampDayHours } from "@/lib/geo/shop-google";
import { getSettings, UserError } from "@/lib/planning";
import { assertMayServe } from "@/lib/rep-scope";
import { distanceM, type HoursPeriod, type HoursSource } from "@/lib/shop-hours";
import { todayIn } from "@/lib/time";

async function staffFor(customerId: string) {
  const user = await assertUser(PIPELINE);
  const db = await getDb();
  await assertMayServe(db, user, customerId);
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!c) throw new UserError("Customer not found.");
  const s = await getSettings(db);
  return { db, c, today: todayIn(s.timezone) };
}

/** Orders still to deliver from today on take the shop's new hours (routes show them on next optimise). */
async function restamp(db: DB, customerId: string, today: string) {
  const days = await db
    .selectDistinct({ date: orders.deliveryDate })
    .from(orders)
    .where(and(eq(orders.customerId, customerId), gte(orders.deliveryDate, today), inArray(orders.status, ["pending", "planned", "dispatched"])));
  for (const d of days) await stampDayHours(db, d.date);
}

function done(customerId: string) {
  revalidatePath(`/admin/customers/${customerId}`);
  revalidatePath("/admin/planner");
  revalidatePath("/admin/shipments");
  revalidatePath("/driver");
}

const googleProblem = (err: unknown) => {
  if (err instanceof GoogleUnavailable) throw new UserError(`Google Maps didn't answer: ${err.message}`);
  throw err;
};

/** Looks the shop up on Google Maps now (hours, parking, still open). */
export async function checkShopOnGoogle(customerId: string) {
  return attempt(async () => {
    const { db, c, today } = await staffFor(customerId);
    if (!googleConfigured()) throw new UserError("Google Maps isn't set up: add GOOGLE_MAPS_API_KEY with Places API (New) turned on.");
    const r = await lookUpShop(db, c, today).catch(googleProblem);
    await restamp(db, customerId, today);
    done(customerId);
    return { message: r === "found" ? "Shop found on Google Maps" : "Not found on Google Maps. Use Find on Google Maps to pick it." };
  });
}

export type ListingChoice = { id: string; name: string; address: string; distanceM: number | null };

/** Google Maps listings for what staff typed, closest to the shop first. */
export async function searchShopListings(customerId: string, query: string) {
  return attempt<ListingChoice[]>(async () => {
    const { c } = await staffFor(customerId);
    const q = String(query ?? "").trim();
    if (q.length < 2) throw new UserError("Type the shop's name.");
    const near = c.lat !== null && c.lng !== null ? { lat: c.lat, lng: c.lng } : null;
    const list = (await searchPlaces(q, near).catch(googleProblem)).map(asCandidate);
    const data = list
      .map((p) => ({ id: p.id, name: p.name, address: p.address, distanceM: near && p.lat !== null && p.lng !== null ? Math.round(distanceM(near, { lat: p.lat, lng: p.lng })) : null }))
      .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
    return { data };
  });
}

/** Staff chose which Google Maps listing is this shop: its hours are used from now on. */
export async function chooseShopListing(customerId: string, placeId: string) {
  return attempt(async () => {
    const { db, today } = await staffFor(customerId);
    if (!(await linkPlace(db, customerId, String(placeId), today).catch(googleProblem))) throw new UserError("That listing couldn't be read. Search again.");
    await restamp(db, customerId, today);
    done(customerId);
    return { message: "Linked to Google Maps" };
  });
}

/**
 * How the shop's hours are kept: from Google, typed here (the hours they can take a delivery,
 * which may differ from their opening hours), or not used at all.
 */
export async function saveShopHours(customerId: string, source: HoursSource, periods: HoursPeriod[]) {
  return attempt(async () => {
    const { db, c, today } = await staffFor(customerId);
    if (source !== "google" && source !== "manual" && source !== "off") throw new UserError("Choose where the hours come from.");
    if (source === "manual") {
      if (!Array.isArray(periods)) throw new UserError("Invalid hours.");
      const clean: HoursPeriod[] = [];
      for (const p of periods) {
        const day = Number(p?.day);
        const open = Number(p?.open);
        const close = Number(p?.close);
        if (![1, 2, 3, 4, 5, 6, 7].includes(day) || !Number.isInteger(open) || !Number.isInteger(close) || open < 0 || close > 1440) throw new UserError("Invalid hours.");
        if (close <= open) throw new UserError("Each day's closing time must be after it opens.");
        clean.push({ day, open, close });
      }
      await db.update(customers).set({ hoursSource: "manual", hours: clean.sort((a, b) => a.day - b.day) }).where(eq(customers.id, customerId));
    } else if (source === "off") {
      await db.update(customers).set({ hoursSource: "off" }).where(eq(customers.id, customerId));
    } else {
      await db.update(customers).set({ hoursSource: "google" }).where(eq(customers.id, customerId));
      // Back to Google: its hours again straight away (when it's set up).
      if (googleConfigured()) await lookUpShop(db, { ...c, hoursSource: "google" }, today).catch(googleProblem);
    }
    await restamp(db, customerId, today);
    done(customerId);
    return { message: "Delivery hours saved" };
  });
}

/** Where to park and how to get the goods in: shown to the driver at this shop. */
export async function saveParkingNote(customerId: string, note: string, clearSpot = false) {
  return attempt(async () => {
    const { db } = await staffFor(customerId);
    await db
      .update(customers)
      .set({ parkingNote: String(note ?? "").trim().slice(0, 300) || null, ...(clearSpot && { parkingLat: null, parkingLng: null }) })
      .where(eq(customers.id, customerId));
    done(customerId);
    return { message: "Parking saved" };
  });
}
