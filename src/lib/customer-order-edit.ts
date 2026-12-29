import "server-only";
import { and, eq } from "drizzle-orm";
import type { DB } from "./db";
import { orders, promoCodes, salesOrderItems, salesOrders, type settings } from "./db/schema";
import { aud } from "./money";
import { customerChangeBlocker } from "./order-changes";
import { assertCanOrder } from "./holds";
import { editSummary, logOrder, orderSnapshot } from "./order-log";
import { defaultDeliveryFee, discountAfterChange, orderTotals } from "./order-totals";
import { UserError } from "./planning";
import { canSeePrices, catalogFor, type Customer, openBalance } from "./shop";
import { type StaffLine, updateStaffOrder } from "./staff-orders";
import { asEntered, cartonSize, formatCartons } from "./stock-units";
import { todayIn } from "./time";

// A customer changes their own order on the day they placed it: products added, taken off, or
// quantities changed. Prices come from their own price list (a line they already had keeps the
// price it was ordered at), stock follows the change as it does for staff edits, and the office
// sees it flagged on the order with what changed.

/** `qty` is whole cartons when `byCarton`, otherwise units (as in the cart). */
export type MyLine = { productId: string; qty: number; byCarton: boolean };

type Item = typeof salesOrderItems.$inferSelect;
type Settings = typeof settings.$inferSelect;

/** What the customer's page was showing: if the order has changed since (e.g. the office edited it), their change isn't applied over it. */
export function orderVersion(so: { totalCents: number }, items: Pick<Item, "productId" | "qty" | "lineCents">[]) {
  return [so.totalCents, ...items.map((i) => `${i.productId}:${i.qty}:${i.lineCents}`).sort()].join("|");
}

/** Whether the order's delivery has left: dispatched, delivered or failed (planned for a route is still fine). */
export async function goodsMoving(db: DB, deliveryOrderId: string | null) {
  if (!deliveryOrderId) return false;
  const [d] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, deliveryOrderId)).limit(1);
  return !!d && d.status !== "pending" && d.status !== "planned";
}

function merge(lines: MyLine[]) {
  const wanted = new Map<string, MyLine>();
  for (const l of (Array.isArray(lines) ? lines : []).slice(0, 300)) {
    const productId = String(l?.productId ?? "");
    const qty = Number(l?.qty);
    if (!/^[0-9a-f-]{36}$/i.test(productId)) throw new UserError("Reload the page and try again.");
    if (!Number.isInteger(qty) || qty < 0 || qty > 9999) throw new UserError("Quantities must be whole numbers.");
    if (qty === 0) continue;
    const byCarton = l.byCarton === true;
    const m = wanted.get(productId);
    if (m && m.byCarton !== byCarton) throw new UserError("A product is on the order twice, once by the carton and once loose. Keep one line for it.");
    wanted.set(productId, { productId, qty: (m?.qty ?? 0) + qty, byCarton });
  }
  return wanted;
}

/**
 * Applies the customer's change. Refused (nothing changes) once the order is paid, packing has
 * started, or it's past midnight on the day it was placed; when there isn't enough stock for what's
 * added; or when the order would drop under the minimum or past their credit limit. `byStaff`:
 * office staff made it from the customer's account, so it's noted as theirs.
 */
export async function changeMyOrder(db: DB, customer: Customer, userId: string, salesOrderId: string, input: { lines: MyLine[]; seen: string; byStaff?: boolean }, s: Settings, now = new Date()) {
  if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
  assertCanOrder(customer);
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, salesOrderId), eq(salesOrders.customerId, customer.id)))
    .limit(1);
  if (!so) throw new UserError("Order not found.");
  const blocked = customerChangeBlocker(so, await goodsMoving(db, so.deliveryOrderId), s.timezone, now);
  if (blocked) throw new UserError(blocked);
  const items = await db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id));
  if (orderVersion(so, items) !== input.seen) throw new UserError("This order has just been changed by our team. Reload the page to see it, then make your change again.");
  // A line with no product (typed in by hand) can't be priced again: the office changes those.
  if (items.some((i) => !i.productId)) throw new UserError("Please call us to change this order.");

  const wanted = merge(input.lines);
  if (!wanted.size) throw new UserError("An order needs at least one product. To take everything off, cancel the order instead.");
  const old = new Map(items.map((i) => [i.productId!, i]));
  const unchanged =
    wanted.size === old.size &&
    [...wanted.values()].every((l) => {
      const was = old.get(l.productId);
      if (!was) return false;
      const e = asEntered(was);
      return e.qty === l.qty && (e.by === "carton") === l.byCarton;
    });
  if (unchanged) return { changed: false as const, number: so.number };

  const priced = new Map((await catalogFor(db, customer, [...wanted.keys()])).map((p) => [p.id, p]));
  const lines: (StaffLine & { gst: boolean })[] = [];
  for (const l of wanted.values()) {
    const was = old.get(l.productId);
    const entered = was ? asEntered(was) : null;
    const p = priced.get(l.productId);
    // Same product, ordered the same way: it keeps the price it was ordered at.
    const sameWay = !!entered && (entered.by === "carton") === l.byCarton;
    const name = p?.name ?? was?.name ?? "A product";
    if (!p && !sameWay) throw new UserError(`${name} is no longer available.`);
    const per = l.byCarton ? (p ? cartonSize(p.packSize, p.unit) : was!.perCarton) : null;
    if (l.byCarton && !per) throw new UserError(`${name} can't be ordered by the carton.`);
    const units = per ? l.qty * per : l.qty;
    let unitPriceCents: number;
    if (sameWay) unitPriceCents = entered!.unitPriceCents;
    else if (l.byCarton) {
      if (p!.cartonPriceCents === null) throw new UserError(`${name} can't be ordered by the carton.`);
      unitPriceCents = p!.cartonPriceCents;
    } else unitPriceCents = p!.priceCents!;

    const more = units - (was?.qty ?? 0);
    if (more !== 0 || !sameWay) {
      if (!p) throw new UserError(`${name} is no longer available, so it can only stay as it is or come off.`);
      if (!l.byCarton && units < p.minQty) throw new UserError(`${name}: the minimum order is ${p.minQty}.`);
      if (more > 0 && more > p.stock) {
        throw new UserError(p.stock <= 0 ? `${name} is out of stock.` : `${name}: only ${per ? formatCartons(p.stock, per) : p.stock} more in stock.`);
      }
    }
    lines.push({ productId: l.productId, qty: l.qty, unitPriceCents, by: l.byCarton ? "carton" : "unit", gst: p?.gst ?? was!.gst });
  }

  // Delivery fee: the shop's rule (free above the threshold), unless the office set this order's
  // fee by hand, which then stays as they set it. A pickup has none, whatever it comes to.
  const charged = lines.map((l) => ({ qty: l.qty, unitPriceCents: l.unitPriceCents, gst: l.gst }));
  const subtotal = charged.reduce((t, l) => t + l.qty * l.unitPriceCents, 0);
  const setByHand = so.pickup || so.deliveryFeeCents !== defaultDeliveryFee(so.subtotalCents, s);
  const totals = orderTotals(charged, setByHand ? so.deliveryFeeCents : defaultDeliveryFee(subtotal, s), discountAfterChange(so, subtotal));
  // Under the minimum: only refused when it's going down (an order the office took below it can still grow).
  if (totals.subtotalCents < s.minOrderCents && totals.subtotalCents < so.subtotalCents) {
    throw new UserError(`The minimum order is ${aud(s.minOrderCents)} before GST.`);
  }
  if (customer.firstOrderOfferOrderId === so.id && customer.firstOrderMinCents !== null && totals.subtotalCents < customer.firstOrderMinCents) {
    throw new UserError(`Your first-order offer needs at least ${aud(customer.firstOrderMinCents)} before GST. Keep the order at that or more.`);
  }
  // Their promotion code asked for a minimum: the order can't drop under it and keep the discount.
  if (so.promoCodeId && totals.subtotalCents < so.subtotalCents) {
    const [promo] = await db.select({ min: promoCodes.minSubtotalCents }).from(promoCodes).where(eq(promoCodes.id, so.promoCodeId)).limit(1);
    if (promo && totals.subtotalCents < promo.min) throw new UserError(`Your promo code needs at least ${aud(promo.min)} before GST. Keep the order at that or more.`);
  }
  if (so.paymentMethod === "invoice" && customer.creditLimitCents !== null && totals.totalCents > so.totalCents) {
    const balance = await openBalance(db, customer.id);
    if (balance + totals.totalCents - so.totalCents > customer.creditLimitCents) {
      throw new UserError("This change would take your account over its credit limit. Please contact us.");
    }
  }

  const before = await orderSnapshot(db, so.id);
  const r = await updateStaffOrder(
    db,
    so.id,
    {
      deliveryDate: so.deliveryDate,
      recipient: so.recipient,
      phone: so.phone,
      address: so.address,
      instructions: so.instructions,
      windowStartMin: so.windowStartMin,
      windowEndMin: so.windowEndMin,
      notes: so.notes,
      deliveryFeeCents: totals.deliveryFeeCents,
      lines: lines.map(({ gst: _, ...l }) => l),
    },
    todayIn(s.timezone, now),
  );
  if (!input.byStaff) await db.update(salesOrders).set({ customerChangedAt: now }).where(eq(salesOrders.id, so.id));
  const detail = before ? editSummary(before, await orderSnapshot(db, so.id)) : null;
  await logOrder(db, so.id, userId, input.byStaff ? "edited" : "customer_edited", detail);
  return { changed: true as const, number: so.number, detail, filled: r.filled };
}
