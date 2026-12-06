import "server-only";
import { and, inArray, ne } from "drizzle-orm";
import type { DB } from "./db";
import { orders, salesOrderItems, salesOrders } from "./db/schema";
import type { DeliveryState } from "./money";

// How much of an invoice's goods have reached the customer: all of it, part of it (some went, the
// rest waits on back orders split off it), or none yet. Goods split off onto a back order still
// count for the invoice they came from, so the office (and the customer) can see what's still owed.

// The labels are DELIVERY_STATE in money.ts.

/** Goods still to reach the customer: on a back order (or still waiting on the order itself). */
export type StillToSend = { id: string; number: string; items: { name: string; qty: number; unit: string }[] };
export type Shipping = { state: DeliveryState; still: StillToSend[] };

type Order = Pick<typeof salesOrders.$inferSelect, "id" | "number" | "deliveryOrderId">;

/** Back orders nest (one sent with goods still missing splits again), so this many levels at most. */
const DEPTH = 6;

/** The delivery state of each order's invoice, by order id. */
export async function shippingFor(db: DB, list: Order[]): Promise<Map<string, Shipping>> {
  const out = new Map<string, Shipping>();
  if (!list.length) return out;

  // Every back order made from these orders, however deep, with the order it all started from.
  const rootOf = new Map<string, string>();
  const backs: (Order & { status: string; root: string })[] = [];
  let frontier = list.map((o) => o.id);
  for (const o of list) rootOf.set(o.id, o.id);
  for (let i = 0; i < DEPTH && frontier.length; i++) {
    const kids = await db
      .select({ id: salesOrders.id, number: salesOrders.number, deliveryOrderId: salesOrders.deliveryOrderId, status: salesOrders.status, parent: salesOrders.backOrderOf })
      .from(salesOrders)
      .where(and(inArray(salesOrders.backOrderOf, frontier), ne(salesOrders.status, "cancelled")));
    for (const k of kids) {
      const root = rootOf.get(k.parent!)!;
      rootOf.set(k.id, root);
      backs.push({ ...k, root });
    }
    frontier = kids.map((k) => k.id);
  }

  const deliveryIds = [...list, ...backs].map((o) => o.deliveryOrderId).filter((x): x is string => !!x);
  const delivered = new Set(
    deliveryIds.length
      ? (await db.select({ id: orders.id, status: orders.status }).from(orders).where(inArray(orders.id, deliveryIds))).filter((d) => d.status === "delivered").map((d) => d.id)
      : [],
  );
  const isDelivered = (o: Order) => !!o.deliveryOrderId && delivered.has(o.deliveryOrderId);

  // What hasn't arrived: every line of a back order not delivered yet, and lines still waiting on the order itself.
  const open = backs.filter((b) => !isDelivered(b));
  const lines = await db
    .select({ order: salesOrderItems.salesOrderId, name: salesOrderItems.name, qty: salesOrderItems.qty, waiting: salesOrderItems.backorderQty, unit: salesOrderItems.unit })
    .from(salesOrderItems)
    .where(inArray(salesOrderItems.salesOrderId, [...list.map((o) => o.id), ...open.map((b) => b.id)]));

  for (const o of list) {
    const still: StillToSend[] = [];
    const own = lines.filter((l) => l.order === o.id && l.waiting > 0).map((l) => ({ name: l.name, qty: l.waiting, unit: l.unit }));
    if (own.length) still.push({ id: o.id, number: o.number, items: own });
    for (const b of open.filter((b) => b.root === o.id)) {
      const items = lines.filter((l) => l.order === b.id).map((l) => ({ name: l.name, qty: l.qty, unit: l.unit }));
      if (items.length) still.push({ id: b.id, number: b.number, items });
    }
    out.set(o.id, { state: !isDelivered(o) ? "not_delivered" : still.length ? "partly" : "delivered", still });
  }
  return out;
}

/** One order's: see shippingFor. */
export async function shippingOf(db: DB, so: Order) {
  return (await shippingFor(db, [so])).get(so.id)!;
}
