import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "./db";
import { deliveryEvents, orders, routes, routeStops, salesOrders } from "./db/schema";

/**
 * The office marks shop orders delivered itself (e.g. a delivery nobody confirmed on the phone,
 * or goods the customer collected). No photo or signature: the delivery is recorded as done by
 * the office, its stop on a driver's route is ticked off, and the customer isn't emailed.
 * Returns how many were marked and why the others weren't.
 */
export async function markDeliveredByOffice(db: DB, salesOrderIds: string[], userId: string, now = new Date()) {
  const rows = await db
    .select({ so: salesOrders, delivery: orders })
    .from(salesOrders)
    .leftJoin(orders, eq(orders.id, salesOrders.deliveryOrderId))
    .where(inArray(salesOrders.id, salesOrderIds.slice(0, 500)));
  let done = 0;
  const skipped: { number: string; reason: string }[] = [];
  for (const { so, delivery } of rows) {
    if (so.status !== "confirmed") {
      skipped.push({ number: so.number, reason: so.status === "cancelled" ? "This order is cancelled." : "Confirm the order first." });
      continue;
    }
    if (!delivery) {
      skipped.push({ number: so.number, reason: "This order has no delivery yet." });
      continue;
    }
    if (delivery.status === "delivered") {
      skipped.push({ number: so.number, reason: "Already delivered." });
      continue;
    }
    await db.transaction(async (t) => {
      const tx = t as unknown as DB;
      // Its stop on a driver's route, if it's on one: ticked off, and the route done when it was the last.
      const [stop] = await tx
        .select({ id: routeStops.id, routeId: routeStops.routeId, driverId: routes.driverId })
        .from(routeStops)
        .innerJoin(routes, eq(routes.id, routeStops.routeId))
        .where(and(eq(routeStops.orderId, delivery.id), eq(routeStops.status, "pending")))
        .limit(1);
      if (stop) {
        await tx.update(routeStops).set({ status: "delivered", completedAt: now }).where(eq(routeStops.id, stop.id));
        const [left] = await tx
          .select({ id: routeStops.id })
          .from(routeStops)
          .where(and(eq(routeStops.routeId, stop.routeId), eq(routeStops.status, "pending")))
          .limit(1);
        if (!left) await tx.update(routes).set({ status: "completed", completedAt: now }).where(eq(routes.id, stop.routeId));
      }
      await tx.update(orders).set({ status: "delivered", updatedAt: now }).where(eq(orders.id, delivery.id));
      await tx.insert(deliveryEvents).values({
        orderId: delivery.id,
        driverId: stop?.driverId ?? null,
        userId,
        type: "delivered",
        note: "Marked delivered by the office",
        createdAt: now,
      });
      await tx.update(salesOrders).set({ fulfilment: "loaded" }).where(eq(salesOrders.id, so.id));
    });
    done++;
  }
  return { done, skipped };
}
