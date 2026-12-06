import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, orders, salesOrderItems, salesOrderNo, salesOrders } from "./db/schema";
import { releaseOrderCredit } from "./credit";
import { shiftDate } from "./dates";
import { issueInvoice } from "./invoices";
import { amountDue, aud } from "./money";
import { orderTotals } from "./order-totals";
import { UserError } from "./planning";
import { createDeliveryOrder, dueIn } from "./shop";
import { chargedLine } from "./staff-orders";

// Back orders. A confirmed order whose goods aren't all in stock keeps only what's there; what's
// still waiting moves to a new order of its own (a back order, "Waiting for delivery"), so the tax
// invoice charges only what goes out and the rest can't be forgotten. The back order has no tax
// invoice or delivery until staff send it once its goods are in; then it gets both, like any order.

type Item = typeof salesOrderItems.$inferSelect;
type Order = typeof salesOrders.$inferSelect;

/**
 * `qty` of a line, priced as the line was: by the carton when it's whole cartons, else by the
 * unit at the carton price shared out per unit.
 */
function part(it: Item, qty: number) {
  if (it.perCarton && it.cartonPriceCents !== null && qty % it.perCarton === 0)
    return {
      qty,
      unitPriceCents: it.unitPriceCents,
      lineCents: (qty / it.perCarton) * it.cartonPriceCents,
      perCarton: it.perCarton,
      cartonPriceCents: it.cartonPriceCents,
    };
  return {
    qty,
    unitPriceCents: it.unitPriceCents,
    lineCents: qty * it.unitPriceCents,
    perCarton: null,
    cartonPriceCents: null,
  };
}

/** Why the waiting goods can't be split off this order, or null. */
export function splitBlocker(so: Pick<Order, "status" | "paymentMethod">, items: Pick<Item, "qty" | "backorderQty">[]) {
  if (so.status !== "confirmed" && so.status !== "back_order") return "Only a confirmed order can be split.";
  if (so.paymentMethod === "card") return "Card orders can't be split: they were paid in full.";
  if (!items.some((i) => i.backorderQty > 0)) return "Nothing on this order is waiting for stock.";
  if (items.every((i) => i.backorderQty === i.qty)) return "Everything on this order is still waiting for stock, so there's nothing to send yet.";
  return null;
}

/** The split itself, in the caller's transaction, with the order already locked. */
async function split(tx: DB, so: Order, by: string | null) {
  const items = await tx.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)).orderBy(asc(salesOrderItems.id));
  const blocked = splitBlocker(so, items);
  if (blocked) throw new UserError(blocked);

  const kept: Item[] = [];
  const moved: (ReturnType<typeof part> & { it: Item })[] = [];
  for (const it of items) {
    if (it.backorderQty === 0) {
      kept.push(it);
      continue;
    }
    moved.push({ it, ...part(it, it.backorderQty) });
    const rest = it.qty - it.backorderQty;
    if (rest === 0) {
      await tx.delete(salesOrderItems).where(eq(salesOrderItems.id, it.id));
      continue;
    }
    const next = part(it, rest);
    await tx
      .update(salesOrderItems)
      .set({ ...next, backorderQty: 0 })
      .where(eq(salesOrderItems.id, it.id));
    kept.push({ ...it, ...next, backorderQty: 0 });
  }

  // What's left on this order: its delivery fee stays with it.
  const totals = orderTotals(kept.map(chargedLine), so.deliveryFeeCents);
  if (totals.totalCents < so.paidCents)
    throw new UserError(
      `${aud(so.paidCents)} has already been received for ${so.number}, more than the ${aud(totals.totalCents)} left on it once the waiting goods come off. Remove the payment first, or send the order as it is.`,
    );
  const covered = so.creditAppliedCents + so.paidCents;
  await tx
    .update(salesOrders)
    .set({
      ...totals,
      ...(so.invoiceStatus === "final" ? { invoiceChangedAt: new Date() } : {}),
      // Store credit and payments now cover what's left: nothing more to pay.
      ...(covered > 0 && covered >= totals.totalCents && so.paymentStatus === "unpaid" ? { paymentStatus: "paid" as const, paidAt: new Date() } : {}),
    })
    .where(eq(salesOrders.id, so.id));
  // More store credit on it than what's left: the rest goes back to the customer.
  if (covered > totals.totalCents) await releaseOrderCredit(tx, so, totals.totalCents - so.paidCents, `Waiting goods moved to a back order`, by);
  if (so.deliveryOrderId)
    await tx
      .update(orders)
      .set({
        demand: Math.max(
          1,
          kept.reduce((n, l) => n + l.qty, 0),
        ),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, so.deliveryOrderId));

  const backTotals = orderTotals(
    moved.map((m) => chargedLine({ ...m, gst: m.it.gst })),
    0,
  );
  const [back] = await tx
    .insert(salesOrders)
    .values({
      number: sql`'FP-' || nextval('${sql.raw(salesOrderNo.seqName!)}')`,
      customerId: so.customerId,
      userId: by ?? so.userId,
      status: "back_order",
      paymentStatus: "unpaid",
      paymentMethod: so.paymentMethod,
      ...backTotals,
      deliveryDate: so.deliveryDate,
      recipient: so.recipient,
      phone: so.phone,
      address: so.address,
      instructions: so.instructions,
      windowStartMin: so.windowStartMin,
      windowEndMin: so.windowEndMin,
      notes: so.notes,
      backOrderOf: so.id,
      idempotencyKey: `back-order:${randomUUID()}`,
      // Ordered when the original was: it keeps its place in the queue for incoming stock.
      createdAt: so.createdAt,
    })
    .returning();
  await tx.insert(salesOrderItems).values(
    moved.map(({ it, ...line }) => ({
      salesOrderId: back.id,
      productId: it.productId,
      sku: it.sku,
      name: it.name,
      packSize: it.packSize,
      unit: it.unit,
      gst: it.gst,
      ...line,
      backorderQty: it.backorderQty,
    })),
  );
  return back;
}

/**
 * Moves everything on an order that's still waiting for stock to a new back order. The order keeps
 * what's in stock (its tax invoice changes to match); the back order waits for the goods.
 */
export async function splitBackOrder(db: DB, salesOrderId: string, by: string | null) {
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
    if (!so) throw new UserError("Order not found.");
    return split(tx, so, by);
  });
}

/**
 * Splits off the waiting goods of each order that has any, where it can (used when orders are
 * marked shipped or delivered: what didn't go mustn't stay on the invoice). Returns the back
 * orders made, and the orders that couldn't be split and why.
 */
export async function splitWaiting(db: DB, ids: string[], by: string | null) {
  const made: { from: string; number: string }[] = [];
  const kept: { number: string; reason: string }[] = [];
  if (!ids.length) return { made, kept };
  const waiting = await db
    .selectDistinct({ id: salesOrders.id, number: salesOrders.number })
    .from(salesOrders)
    .innerJoin(salesOrderItems, eq(salesOrderItems.salesOrderId, salesOrders.id))
    .where(and(inArray(salesOrders.id, ids.slice(0, 500)), eq(salesOrders.status, "confirmed"), gt(salesOrderItems.backorderQty, 0)));
  for (const w of waiting) {
    try {
      const back = await splitBackOrder(db, w.id, by);
      made.push({ from: w.number, number: back.number });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      kept.push({ number: w.number, reason: e.message });
    }
  }
  return { made, kept };
}

/**
 * Sends a back order on `date`: what's in stock goes ahead with its tax invoice issued now and a
 * delivery in the planner; anything still waiting is split off into another back order first.
 */
export async function deliverBackOrder(db: DB, salesOrderId: string, date: string, today: string, by: string | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError("Choose a delivery date.");
  if (date < today) throw new UserError("The delivery date can't be in the past.");
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
    if (!so) throw new UserError("Order not found.");
    if (so.status !== "back_order") throw new UserError("This isn't a back order waiting for delivery.");
    const items = await tx
      .select({
        qty: salesOrderItems.qty,
        backorderQty: salesOrderItems.backorderQty,
      })
      .from(salesOrderItems)
      .where(eq(salesOrderItems.salesOrderId, so.id));
    if (items.every((i) => i.backorderQty === i.qty)) throw new UserError("None of it is in stock yet.");
    const rest = items.some((i) => i.backorderQty > 0) ? await split(tx, so, by) : null;
    const [customer] = await tx.select().from(customers).where(eq(customers.id, so.customerId)).limit(1);
    // What's left to pay on what goes now (the split may have taken some off).
    const [now] = rest ? await tx.select().from(salesOrders).where(eq(salesOrders.id, so.id)) : [so];
    if (customer.mustPayFirst && amountDue(now) > 0) throw new UserError(`${customer.name} must pay before ordering: record the payment for ${so.number} first.`);
    const [sent] = await tx
      .update(salesOrders)
      .set({
        status: "confirmed",
        ...issueInvoice(),
        deliveryDate: date,
        dueDate: so.paymentMethod === "invoice" ? shiftDate(date, dueIn[customer.paymentTerms]) : null,
      })
      .where(eq(salesOrders.id, so.id))
      .returning();
    const deliveryOrderId = await createDeliveryOrder(tx, sent, customer);
    return { so: { ...sent, deliveryOrderId }, rest };
  });
}
