import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, orders, salesOrderItems, salesOrderNo, salesOrders, salesPayments } from "./db/schema";
import { applyCreditToOrder, postCredit, releaseOrderCredit } from "./credit";
import { returnStock } from "./stock-allocation";
import { changeStock } from "./stock-ledger";
import { shiftDate } from "./dates";
import { issueInvoice } from "./invoices";
import { amountDue } from "./money";
import { orderTotals } from "./order-totals";
import { UserError } from "./planning";
import { cancelOrder, createDeliveryOrder, dueIn } from "./shop";
import { assertNotHeld } from "./holds";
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

/** Lines to split off by hand, and how many of each (in the line's units). */
export type SplitPick = { itemId: string; qty: number }[];

/**
 * Why goods can't be split off this order, or null. Without `pick`: what's waiting for stock;
 * with it: the ticked lines.
 */
export function splitBlocker(so: Pick<Order, "status">, items: Pick<Item, "id" | "qty" | "backorderQty">[], pick?: SplitPick) {
  if (so.status !== "confirmed" && so.status !== "back_order") return "Only a confirmed order can be split.";
  if (pick) {
    const moving = new Map(pick.map((p) => [p.itemId, p.qty]));
    if (![...moving.values()].some((q) => q > 0)) return "Tick the goods to split off.";
    if (items.every((i) => (moving.get(i.id) ?? 0) >= i.qty)) return "That's everything on the order: nothing would be left to send.";
    return null;
  }
  if (!items.some((i) => i.backorderQty > 0)) return "Nothing on this order is waiting for stock.";
  if (items.every((i) => i.backorderQty === i.qty)) return "Everything on this order is still waiting for stock, so there's nothing to send yet.";
  return null;
}

/**
 * The split itself, in the caller's transaction, with the order already locked. Moves what's
 * waiting for stock (or, with `pick`, the ticked goods) to a new back order. Ticked units the order
 * was holding aren't on the shelf after all: they're written off the stock count, and the back
 * order waits for new ones. Money already received stays with what's left as far as it goes; the
 * rest moves to the back order with the goods, so nothing is paid twice or lost.
 */
async function split(tx: DB, so: Order, by: string | null, pick?: SplitPick) {
  const items = await tx.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)).orderBy(asc(salesOrderItems.id));
  const blocked = splitBlocker(so, items, pick);
  if (blocked) throw new UserError(blocked);
  if (pick && so.deliveryOrderId) {
    const [d] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, so.deliveryOrderId));
    if (d?.status === "delivered") throw new UserError("This order has been delivered. For goods that didn't arrive, use a customer return.");
  }
  const wanted = new Map((pick ?? []).map((p) => [p.itemId, p.qty]));

  const kept: Item[] = [];
  const moved: (ReturnType<typeof part> & { it: Item; writeOff: number })[] = [];
  for (const it of items) {
    // How many go, and how many of those the order was holding (rather than waiting for).
    const q = pick ? Math.max(0, Math.min(it.qty, Math.floor(wanted.get(it.id) ?? 0))) : it.backorderQty;
    if (q === 0) {
      kept.push(it);
      continue;
    }
    const fromWaiting = Math.min(q, it.backorderQty);
    moved.push({ it, ...part(it, q), writeOff: q - fromWaiting });
    const rest = it.qty - q;
    if (rest === 0) {
      await tx.delete(salesOrderItems).where(eq(salesOrderItems.id, it.id));
      continue;
    }
    const next = { ...part(it, rest), backorderQty: it.backorderQty - fromWaiting };
    await tx.update(salesOrderItems).set(next).where(eq(salesOrderItems.id, it.id));
    kept.push({ ...it, ...next });
  }

  // What's left on this order (its delivery fee stays with it), and the back order's share.
  // A promotion code's discount goes with the goods, in proportion: together they keep all of it.
  const goods = (ls: { lineCents: number }[]) => ls.reduce((t, l) => t + l.lineCents, 0);
  const all = goods(kept) + goods(moved);
  const discountKeep = all > 0 ? Math.round((so.discountCents * goods(kept)) / all) : 0;
  const totals = orderTotals(kept.map(chargedLine), so.deliveryFeeCents, discountKeep);
  const backTotals = orderTotals(
    moved.map((m) => chargedLine({ ...m, gst: m.it.gst })),
    0,
    so.discountCents - discountKeep,
  );
  // Credit and payments cover what's left first; the rest goes with the goods.
  const creditKeep = Math.min(so.creditAppliedCents, totals.totalCents);
  const paidKeep = Math.min(so.paidCents, totals.totalCents - creditKeep);
  const creditMove = so.creditAppliedCents - creditKeep;
  const paidMove = so.paidCents - paidKeep;
  // Paid in full without payments on record (by card through Stripe, or marked paid long ago): both halves are paid.
  const paidOutright = so.paymentStatus === "paid" && so.paidCents + so.creditAppliedCents < so.totalCents;
  const covered = creditKeep + paidKeep;
  await tx
    .update(salesOrders)
    .set({
      ...totals,
      paidCents: paidKeep,
      ...(so.invoiceStatus === "final" ? { invoiceChangedAt: new Date() } : {}),
      // Store credit and payments now cover what's left: nothing more to pay.
      ...(covered > 0 && covered >= totals.totalCents && so.paymentStatus === "unpaid" ? { paymentStatus: "paid" as const, paidAt: new Date() } : {}),
    })
    .where(eq(salesOrders.id, so.id));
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

  const [back] = await tx
    .insert(salesOrders)
    .values({
      number: sql`'SO-' || nextval('${sql.raw(salesOrderNo.seqName!)}')`,
      customerId: so.customerId,
      userId: by ?? so.userId,
      status: "back_order",
      // Paid or not once the money has moved, below.
      paymentStatus: "unpaid",
      paymentMethod: so.paymentMethod,
      // The card payment it was part of: a refund if it's cancelled comes out of the same one.
      stripeSessionId: so.paymentMethod === "card" ? so.stripeSessionId : null,
      ...backTotals,
      promoCodeId: so.promoCodeId,
      promoCode: so.promoCode,
      promoPercentBp: so.promoPercentBp,
      paidCents: paidMove,
      deliveryDate: so.deliveryDate,
      recipient: so.recipient,
      phone: so.phone,
      address: so.address,
      instructions: so.instructions,
      windowStartMin: so.windowStartMin,
      windowEndMin: so.windowEndMin,
      pickup: so.pickup,
      notes: so.notes,
      backOrderOf: so.id,
      idempotencyKey: `back-order:${randomUUID()}`,
      // Ordered when the original was: it keeps its place in the queue for incoming stock.
      createdAt: so.createdAt,
    })
    .returning();
  await tx.insert(salesOrderItems).values(
    moved.map(({ it, writeOff: _w, ...line }) => ({
      salesOrderId: back.id,
      productId: it.productId,
      sku: it.sku,
      name: it.name,
      packSize: it.packSize,
      unit: it.unit,
      gst: it.gst,
      ...line,
      // All of it waits for stock: what was held and isn't there, and what was already waiting.
      backorderQty: line.qty,
    })),
  );

  // Payments received that the back order now carries: the newest move first, split if need be.
  if (paidMove > 0) {
    let left = paidMove;
    const pays = await tx
      .select()
      .from(salesPayments)
      .where(and(eq(salesPayments.salesOrderId, so.id), isNull(salesPayments.voidedAt)))
      .orderBy(desc(salesPayments.paidOn), desc(salesPayments.createdAt));
    for (const p of pays) {
      if (left <= 0) break;
      const m = Math.min(left, p.amountCents);
      left -= m;
      const note = [p.notes, `Moved with the goods from ${so.number}`].filter(Boolean).join(" · ").slice(0, 500);
      if (m === p.amountCents) await tx.update(salesPayments).set({ salesOrderId: back.id, notes: note }).where(eq(salesPayments.id, p.id));
      else {
        await tx.update(salesPayments).set({ amountCents: p.amountCents - m }).where(eq(salesPayments.id, p.id));
        await tx.insert(salesPayments).values({
          salesOrderId: back.id,
          paidOn: p.paidOn,
          amountCents: m,
          method: p.method,
          reference: p.reference,
          notes: [p.notes, `Part of a payment for ${so.number}`].filter(Boolean).join(" · ").slice(0, 500),
          createdBy: p.createdBy,
        });
      }
    }
  }
  // Store credit beyond what's left goes back to the customer, then onto the back order.
  if (creditMove > 0) {
    await releaseOrderCredit(tx, so, creditKeep, `Moved to back order ${back.number}`, by);
    await applyCreditToOrder(tx, back.id, creditMove, by);
  }
  if (paidOutright || (so.paymentStatus === "paid" && backTotals.totalCents === 0) || (backTotals.totalCents > 0 && paidMove + creditMove >= backTotals.totalCents))
    await tx
      .update(salesOrders)
      .set({ paymentStatus: "paid", paidAt: so.paidAt ?? new Date() })
      .where(eq(salesOrders.id, back.id));

  // Held units that aren't on the shelf: off the order and off the stock count, recorded as such.
  for (const m of moved) {
    if (!m.writeOff || !m.it.productId) continue;
    const ref = { id: so.id, number: so.number, by };
    await returnStock(tx, m.it.productId, m.writeOff, { ...ref, note: `Split off to back order ${back.number}` });
    await changeStock(tx, m.it.productId, -m.writeOff, { type: "adjustment", refType: "sales_order", refId: so.id, refNumber: so.number, note: `Not on the shelf: ${so.number} split, back order ${back.number} waits for new stock`, by });
  }
  const [after] = await tx.select().from(salesOrders).where(eq(salesOrders.id, back.id));
  return after;
}

/**
 * Moves everything on an order that's still waiting for stock (or, with `pick`, the ticked goods)
 * to a new back order. The order keeps the rest (its tax invoice changes to match); the back order
 * waits for the goods.
 */
export async function splitBackOrder(db: DB, salesOrderId: string, by: string | null, pick?: SplitPick) {
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
    if (!so) throw new UserError("Order not found.");
    return split(tx, so, by, pick);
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
    assertNotHeld(customer);
    // What's left to pay on what goes now (the split may have taken some off).
    const [now] = rest ? await tx.select().from(salesOrders).where(eq(salesOrders.id, so.id)) : [so];
    if (customer.mustPayFirst && now.paymentStatus === "unpaid" && amountDue(now) > 0) throw new UserError(`${customer.name} must pay before ordering: record the payment for ${so.number} first.`);
    const [sent] = await tx
      .update(salesOrders)
      .set({
        status: "confirmed",
        // Its tax invoice is dated the day it's sent, not the day it was first ordered.
        ...issueInvoice(new Date(), today),
        deliveryDate: date,
        dueDate: so.paymentMethod === "invoice" ? shiftDate(date, dueIn[customer.paymentTerms]) : null,
      })
      .where(eq(salesOrders.id, so.id))
      .returning();
    const deliveryOrderId = await createDeliveryOrder(tx, sent, customer);
    return { so: { ...sent, deliveryOrderId }, rest };
  });
}

/**
 * The customer doesn't want a back order after all (staff check with them before it's sent): it's
 * cancelled, stock held for it goes to whoever's next, and whatever was paid for it (payments, card,
 * store credit) goes to the customer's store credit. Returns the order and how much became credit.
 */
export async function declineBackOrder(db: DB, salesOrderId: string, by: string | null) {
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
    if (!so) throw new UserError("Order not found.");
    if (so.status !== "back_order") throw new UserError("This isn't a back order waiting for delivery.");
    // Paid for apart from store credit: by payments recorded, or in full (card, or marked paid).
    const paid = so.paymentStatus === "paid" ? Math.max(0, so.totalCents - so.creditAppliedCents) : so.paidCents;
    if (paid > 0)
      await postCredit(tx, { customerId: so.customerId, type: "return_credit", amount: paid / 100, sourceType: "sales_order", sourceId: so.id, sourceNumber: so.number, description: "Back order not wanted: paid amount kept as credit", by });
    if (so.paidCents > 0) {
      // The money stays received; it now sits on the customer's account instead of this order.
      await tx
        .update(salesPayments)
        .set({ voidedAt: new Date(), voidedBy: by, notes: sql`left(coalesce(${salesPayments.notes} || ' · ', '') || 'Turned into store credit: back order not wanted', 500)` })
        .where(and(eq(salesPayments.salesOrderId, so.id), isNull(salesPayments.voidedAt)));
      await tx.update(salesOrders).set({ paidCents: 0 }).where(eq(salesOrders.id, so.id));
    }
    // Gives back held stock and store credit used on it, and cancels it.
    await cancelOrder(tx, so.id);
    const [done] = await tx
      .update(salesOrders)
      .set(paid > 0 || so.creditAppliedCents > 0 ? { paymentStatus: "refunded" } : {})
      .where(eq(salesOrders.id, so.id))
      .returning();
    return { so: done, creditCents: paid + so.creditAppliedCents };
  });
}
