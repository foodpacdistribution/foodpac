"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { type ActionResult, attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { plans, routes } from "@/lib/db/schema";
import { finishStopFromOffice } from "@/lib/driver-stops";
import { readOutcome } from "@/lib/outcome";
import { getT } from "@/lib/i18n/server";
import { UserError } from "@/lib/planning";
import { buildShipment, deleteShipment as removeShipment, recallShipment as recall, sendShipment as send, shipSalesOrders, splitIntoShipments, transferOrder as transfer } from "@/lib/shipments";

function revalidate() {
  for (const p of ["/admin/shipments", "/admin/orders", "/admin/planner", "/admin", "/admin/sales", "/admin/tracking", "/driver"]) revalidatePath(p);
}

async function routeWithDate(routeId: string) {
  const db = await getDb();
  const [row] = await db
    .select({ route: routes, date: plans.deliveryDate })
    .from(routes)
    .innerJoin(plans, eq(plans.id, routes.planId))
    .where(eq(routes.id, routeId))
    .limit(1);
  if (!row) throw new UserError("Shipment not found. Reload the page.");
  return { db, ...row };
}

/**
 * New shipment for a driver, or adds the orders to the one they already have that day.
 * With `send`, it goes straight to the driver's phone as well.
 */
export async function createShipment(date: string, driverId: string, orderIds: string[], opts: { send?: boolean } = {}) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError("Choose a date.");
    if (!orderIds.length) throw new UserError("Select the orders to ship.");
    const db = await getDb();
    const r = await buildShipment(db, date, driverId, orderIds);
    if (opts.send && r) await send(db, r.id);
    revalidate();
    const t = await getT();
    return {
      message: [
        opts.send
          ? t("{number} sent to the driver's phone", { number: r?.number ?? "" })
          : t("Shipment {number} ready: print the docket, then send it to the driver.", { number: r?.number ?? "" }),
        r?.matrixSource === "estimate" && t(ESTIMATE_WARNING),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
}

/**
 * From Sales Orders: the ticked orders onto one driver's shipments (one per delivery day), sent to
 * their phone too with `send`. What can't go is listed with the reason; the rest still goes.
 */
export async function shipSales(salesOrderIds: string[], driverId: string, opts: { send?: boolean } = {}) {
  return attempt<{ made: string[]; skipped: string[] }>(async () => {
    await assertUser(STAFF);
    const ids = [...new Set(Array.isArray(salesOrderIds) ? salesOrderIds.filter((x) => typeof x === "string") : [])].slice(0, 500);
    if (!ids.length) throw new UserError("Select the orders to ship.");
    if (typeof driverId !== "string" || !driverId) throw new UserError("Choose a driver.");
    const db = await getDb();
    const r = await shipSalesOrders(db, ids, driverId);
    if (opts.send) for (const m of r.made) await send(db, m.id);
    revalidate();
    const t = await getT();
    const made = r.made.map((m) =>
      [t(opts.send ? "{number}: {n} orders added and sent to the driver's phone" : "{number}: {n} orders added", { number: m.number, n: m.added }), m.estimate && t(ESTIMATE_WARNING)].filter(Boolean).join(" · "),
    );
    // "Thu, 17 Dec" goes through t() on its own so it reads 12月17日 周四 in Chinese.
    const day = (d: string) => t(new Date(`${d}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }));
    const skipped = r.skipped.map((x) => `${x.number}: ${t(x.reason, x.onShipment ? { shipment: x.onShipment.number, date: day(x.onShipment.date) } : undefined)}`);
    if (!made.length) throw new UserError([t("Nothing was added to a shipment."), ...skipped].join("\n"));
    return { message: made.join(" · "), data: { made, skipped } };
  });
}

const ESTIMATE_WARNING = "road data didn't load, so the stop order is from straight-line distances. Re-optimise it before the driver leaves.";

/**
 * Works out the best stop order again for the stops still to do (from where the driver is, if
 * they've set off). For when the road data didn't load the first time, or the day has changed.
 */
export async function reoptimiseShipment(routeId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const { db, route, date } = await routeWithDate(routeId);
    const r = await buildShipment(db, date, route.driverId, []);
    revalidate();
    const t = await getT();
    if (r?.matrixSource === "estimate") throw new UserError(t("Road data still didn't load. Try again in a minute."));
    return { message: t("{number} re-optimised with road data", { number: r?.number ?? route.number }) };
  });
}

/** Shares the selected orders out between several drivers' shipments (created or added to; not sent yet). */
export async function splitShipments(date: string, driverIds: string[], orderIds: string[]) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError("Choose a date.");
    const db = await getDb();
    const r = await splitIntoShipments(db, date, [...new Set(driverIds)], [...new Set(orderIds)]);
    revalidate();
    const t = await getT();
    if (!r.made.length) throw new UserError(t("None of the orders fit these drivers' vans and shifts."));
    return {
      message: [
        r.made.map((m) => `${m.driver} +${m.added} (${m.number})`).join(" · "),
        r.left > 0 && t("{n} didn't fit and are still ready to ship", { n: r.left }),
        r.matrixSource === "estimate" && t(ESTIMATE_WARNING),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
}

export async function removeFromShipment(routeId: string, orderId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const { db, route, date } = await routeWithDate(routeId);
    await buildShipment(db, date, route.driverId, [], [orderId]);
    revalidate();
    return { message: "Order taken off the shipment" };
  });
}

/** Moves an order not yet delivered to another driver, also once it's on the first driver's phone. */
export async function transferToDriver(routeId: string, orderId: string, toDriverId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (typeof toDriverId !== "string" || !toDriverId) throw new UserError("Choose a driver.");
    const r = await transfer(await getDb(), routeId, orderId, toDriverId);
    revalidate();
    const t = await getT();
    return {
      message: r.sent
        ? t("Moved to {driver} ({number}) and on their phone", { driver: r.driver, number: r.number })
        : t("Moved to {driver} ({number}). Send {number} to put it on their phone.", { driver: r.driver, number: r.number }),
    };
  });
}

export async function sendShipment(routeId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const r = await send(await getDb(), routeId);
    revalidate();
    return { message: `${r.number} sent to the driver's phone` };
  });
}

export async function recallShipment(routeId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    await recall(await getDb(), routeId);
    revalidate();
    return { message: "Shipment taken back from the driver" };
  });
}

export async function deleteShipment(routeId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    await removeShipment(await getDb(), routeId);
    revalidate();
    return { message: "Shipment deleted; its orders are ready to ship again" };
  });
}

/**
 * The office confirms a stop for the driver (delivered but never confirmed on the phone, often
 * found the next day): the signed docket from the album, or a photo, completes it. Or records
 * that it couldn't be delivered.
 */
export async function recordStopOutcome(_prev: unknown, form: FormData): Promise<ActionResult> {
  return attempt(async () => {
    const kind = form.get("kind") === "failed" ? "failed" : "delivered";
    // The rules for a confirmation after the fact (a photo or a signature) are applied with the stop.
    const outcome = await readOutcome(form, kind, { requirePhoto: false, requireSignature: false });
    // The office isn't at the door: where this computer is says nothing about the delivery.
    outcome.at = null;
    await finishStopFromOffice(String(form.get("stopId") ?? ""), outcome);
    revalidate();
    return { message: kind === "delivered" ? "Marked as delivered" : "Delivery issue reported" };
  });
}
