import "server-only";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { DB } from "@/lib/db";
import { salesOrderItems, salesOrders } from "@/lib/db/schema";
import { deliveryStatuses } from "@/lib/portal";
import { customerChangeBlocker } from "@/lib/order-changes";

/**
 * A customer's purchases with item counts and the delivery stage of each, newest first: a page of
 * them (`offset`), or those placed in one month (`month`, YYYY-MM, in the business's timezone `tz`).
 */
export async function listSalesOrders(db: DB, customerId: string, limit = 100, opts: { offset?: number; month?: string; tz?: string } = {}) {
  const tz = opts.tz ?? "Australia/Brisbane";
  const rows = await db
    .select({
      so: salesOrders,
      items: sql<number>`(select coalesce(sum(soi.qty), 0)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
      lines: sql<number>`(select count(*)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
      orderedOn: sql<string>`to_char(${salesOrders.createdAt} at time zone ${tz}, 'YYYY-MM-DD')`,
    })
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, customerId), opts.month ? sql`to_char(${salesOrders.createdAt} at time zone ${tz}, 'YYYY-MM') = ${opts.month}` : undefined))
    .orderBy(desc(salesOrders.createdAt), desc(salesOrders.number))
    .limit(limit)
    .offset(opts.offset ?? 0);
  const delivery = await deliveryStatuses(db, rows.map((r) => r.so.deliveryOrderId).filter((x): x is string => !!x));
  const now = new Date();
  return rows.map(({ so, items, lines, orderedOn }) => {
    const d = so.deliveryOrderId ? (delivery.get(so.deliveryOrderId) ?? null) : null;
    // A hint for the list only ("dispatched" reads as scheduled here); the order page and the change itself check exactly.
    const changeable = !customerChangeBlocker(so, !!d && d.stage !== "received" && d.stage !== "scheduled", tz, now);
    return { ...so, items, lines, orderedOn, delivery: d, changeable };
  });
}

/** The customer's latest order that wasn't cancelled, for "order the same again". */
export async function lastOrder(db: DB, customerId: string) {
  const [row] = await db
    .select({
      id: salesOrders.id,
      number: salesOrders.number,
      createdAt: salesOrders.createdAt,
      totalCents: salesOrders.totalCents,
      products: sql<number>`(select count(*)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
    })
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, customerId), ne(salesOrders.status, "cancelled")))
    .orderBy(desc(salesOrders.createdAt))
    .limit(1);
  return row ?? null;
}
