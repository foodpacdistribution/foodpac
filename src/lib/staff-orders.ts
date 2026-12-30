import "server-only";
import { and, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { productColumns } from "./db/product-columns";
import { customers, orders, type PaymentMethod, products, routeStops, salesOrderItems, salesOrderNo, salesOrders } from "./db/schema";
import { shiftDate } from "./dates";
import { discountAfterChange, orderTotals } from "./order-totals";
import { UserError } from "./planning";
import { applyCreditToOrder, releaseOrderCredit } from "./credit";
import { firstOrderOfferFor, useFirstOrderOffer } from "./first-order-offer";
import { createDeliveryOrder, dueIn } from "./shop";
import { assertNotHeld } from "./holds";
import { fillWaiting, reserveStock, returnStock } from "./stock-allocation";
import { cartonSize } from "./stock-units";
import { awaitingCard } from "./money";
import { paymentsToCredit, recordOnline } from "./sale-payments";
import { issueInvoice } from "./invoices";

/** An order as staff type it in: for phone and email orders, or changes a customer asks for. */
export type StaffOrderInput = {
  customerId: string;
  deliveryDate: string;
  recipient: string;
  phone: string | null;
  address: string;
  instructions: string | null;
  windowStartMin: number | null;
  windowEndMin: number | null;
  notes: string | null;
  deliveryFeeCents: number;
  /**
   * The customer collects it from the warehouse: `address` is then the warehouse's and there's no
   * window or fee (the server action fills those in). It never goes on a van.
   */
  pickup?: boolean;
  /** `qty` and the price are per carton for lines ordered `by: "carton"`, otherwise per unit. */
  lines: StaffLine[];
};

export type SellBy = "unit" | "carton";
export type StaffLine = { productId: string; qty: number; unitPriceCents: number; by?: SellBy };

export const STAFF_METHODS: PaymentMethod[] = ["invoice", "bank_transfer"];

function check(input: StaffOrderInput, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.deliveryDate) || Number.isNaN(Date.parse(input.deliveryDate))) throw new UserError("Choose a delivery date.");
  if (input.deliveryDate < today) throw new UserError("The delivery date can't be in the past.");
  if (!input.recipient.trim()) throw new UserError(input.pickup ? "Enter who will collect the order." : "Enter who will receive the delivery.");
  if (!input.address.trim()) throw new UserError("Enter the delivery address.");
  if (input.windowStartMin !== null && input.windowEndMin !== null && input.windowStartMin >= input.windowEndMin) throw new UserError("The delivery window must end after it starts.");
  if (!Number.isInteger(input.deliveryFeeCents) || input.deliveryFeeCents < 0) throw new UserError("The delivery fee must be $0 or more.");
  // One line per product: the same product twice is added together.
  const merged = new Map<string, StaffLine & { by: SellBy }>();
  for (const l of input.lines) {
    if (!Number.isInteger(l.qty) || l.qty < 0 || l.qty > 99999) throw new UserError("Quantities must be whole numbers.");
    if (!Number.isInteger(l.unitPriceCents) || l.unitPriceCents < 0) throw new UserError("Prices must be $0 or more.");
    if (l.qty === 0) continue;
    const by = l.by === "carton" ? "carton" : "unit";
    const m = merged.get(l.productId);
    if (m && m.by !== by) throw new UserError("A product is on the order twice, once by the carton and once by the unit. Keep one line for it.");
    merged.set(l.productId, m ? { ...m, qty: m.qty + l.qty } : { ...l, by });
  }
  if (!merged.size) throw new UserError("Add at least one product.");
  return [...merged.values()];
}

async function productsFor(tx: DB, ids: string[]) {
  const rows = await tx.select(productColumns).from(products).where(inArray(products.id, ids));
  if (rows.length !== ids.length) throw new UserError("One of the products no longer exists. Reload the page and try again.");
  return new Map(rows.map((p) => [p.id, p]));
}

const snapshot = (p: Pick<typeof products.$inferSelect, "sku" | "name" | "packSize" | "unit" | "gst">) => ({ sku: p.sku, name: p.name, packSize: p.packSize, unit: p.unit, gst: p.gst });

/**
 * A line as it's kept: `qty` in stock units whichever way it was ordered, so stock, picking and
 * returns work the same. A carton line keeps its carton size and price, and is charged by the carton.
 */
export function stockLine(
  p: Pick<typeof products.$inferSelect, "name" | "packSize" | "unit">,
  l: { qty: number; unitPriceCents: number; by: SellBy },
): { qty: number; unitPriceCents: number; lineCents: number; perCarton: number | null; cartonPriceCents: number | null } {
  if (l.by === "carton") {
    const per = cartonSize(p.packSize, p.unit);
    if (!per) throw new UserError(`${p.name} can't be ordered by the carton: its pack size doesn't say how many are in a carton.`);
    if (l.qty * per > 99999) throw new UserError("Quantities must be whole numbers.");
    return { qty: l.qty * per, unitPriceCents: Math.round(l.unitPriceCents / per), lineCents: l.qty * l.unitPriceCents, perCarton: per, cartonPriceCents: l.unitPriceCents };
  }
  return { qty: l.qty, unitPriceCents: l.unitPriceCents, lineCents: l.qty * l.unitPriceCents, perCarton: null, cartonPriceCents: null };
}

/** What a line counts for in the totals: cartons at the carton price, or units at the unit price. */
export const chargedLine = (l: { qty: number; unitPriceCents: number; perCarton: number | null; cartonPriceCents: number | null; gst: boolean }) =>
  l.perCarton && l.cartonPriceCents !== null ? { qty: l.qty / l.perCarton, unitPriceCents: l.cartonPriceCents, gst: l.gst } : l;

/**
 * Places an order for a customer. It's confirmed straight away and goes to the planner; short lines
 * wait for stock. For a customer who must pay first it waits as pending (no delivery) until paid,
 * unless a first-order offer or store credit covers it.
 */
export async function createStaffOrder(db: DB, staffId: string, input: StaffOrderInput & { method: PaymentMethod; idempotencyKey: string; creditCents?: number }, today: string) {
  const [existing] = await db.select().from(salesOrders).where(eq(salesOrders.idempotencyKey, input.idempotencyKey)).limit(1);
  if (existing) return existing;
  const lines = check(input, today);
  if (!STAFF_METHODS.includes(input.method)) throw new UserError("Choose invoice or bank transfer.");
  const [customer] = await db.select().from(customers).where(eq(customers.id, input.customerId)).limit(1);
  if (!customer) throw new UserError("Choose a customer.");
  assertNotHeld(customer);
  if (customer.mustPayFirst && input.method === "invoice") throw new UserError("This customer must pay before ordering, so they can't be invoiced. Choose bank transfer.");

  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const byId = await productsFor(tx, lines.map((l) => l.productId));
    const items = [];
    for (const l of lines) {
      const p = byId.get(l.productId)!;
      const line = stockLine(p, l);
      const { short } = await reserveStock(tx, l.productId, line.qty, { note: `New order · ${customer.name}`, by: staffId });
      items.push({ ...snapshot(p), productId: l.productId, ...line, backorderQty: short });
    }
    const totals = orderTotals(items.map(chargedLine), input.deliveryFeeCents);
    const [so] = await tx
      .insert(salesOrders)
      .values({
        number: sql`'SO-' || nextval('${sql.raw(salesOrderNo.seqName!)}')`,
        customerId: customer.id,
        userId: staffId,
        status: customer.mustPayFirst ? "pending" : "confirmed",
        ...(customer.mustPayFirst ? {} : issueInvoice()),
        paymentStatus: "unpaid",
        paymentMethod: input.method,
        ...totals,
        deliveryDate: input.deliveryDate,
        recipient: input.recipient.trim(),
        phone: input.phone,
        address: input.address.trim(),
        instructions: input.instructions,
        windowStartMin: input.windowStartMin,
        windowEndMin: input.windowEndMin,
        pickup: !!input.pickup,
        notes: input.notes,
        dueDate: input.method === "invoice" ? shiftDate(input.deliveryDate, dueIn[customer.paymentTerms]) : null,
        idempotencyKey: input.idempotencyKey,
      })
      .returning();
    await tx.insert(salesOrderItems).values(items.map((it) => ({ ...it, salesOrderId: so.id })));
    // A first-order offer the store was given comes off first, as it does in the shop.
    const offerCents = Math.min(await firstOrderOfferFor(tx, customer, totals.subtotalCents, so.id), totals.totalCents);
    const offered = offerCents ? await useFirstOrderOffer(tx, so, offerCents, staffId) : 0;
    // Store credit towards the rest, in the same transaction: not enough credit undoes the whole order.
    const credited = input.creditCents && totals.totalCents > offered ? await applyCreditToOrder(tx, so.id, Math.min(input.creditCents, totals.totalCents - offered), staffId) : 0;
    // Must pay first: it goes ahead only once paid (here, when the offer and credit cover it all).
    if (so.status === "pending" && offered + credited < totals.totalCents) return { ...so, deliveryOrderId: null, creditAppliedCents: offered + credited };
    const confirmed = so.status === "pending" ? { ...so, ...(await confirmNow(tx, so.id)) } : so;
    const deliveryOrderId = await createDeliveryOrder(tx, confirmed, customer, items);
    return { ...confirmed, deliveryOrderId, creditAppliedCents: offered + credited };
  });
}

/** A pending order goes ahead: confirmed, with its tax invoice issued now. */
async function confirmNow(tx: DB, id: string) {
  const [so] = await tx.update(salesOrders).set({ status: "confirmed", ...issueInvoice() }).where(eq(salesOrders.id, id)).returning();
  return so;
}

/**
 * Why an order can't be changed at all, or null if it can. A tax invoice can be changed (stock follows),
 * and so can a paid order, card or not (what was paid follows: see updateStaffOrder).
 */
export function editBlocker(so: Pick<typeof salesOrders.$inferSelect, "status" | "paymentMethod" | "paymentStatus" | "paidCents">) {
  if (so.status === "cancelled") return "This order is cancelled.";
  // The customer may be paying the old total this very moment.
  if (awaitingCard(so)) return "This card order hasn't been paid yet, so it can't be changed. It can once the payment has come through.";
  return null;
}

/**
 * Why the delivery day, address and time can't change any more (the goods have gone), or null.
 * Lines and prices still can: less puts the difference back on the shelf, more takes it from stock.
 */
export function deliveryLocked(so: Pick<typeof salesOrders.$inferSelect, "fulfilment">, deliveryStatus: string | null) {
  // A failed drop came back on the van, so it can be changed and sent again.
  if (deliveryStatus === "failed") return null;
  if (deliveryStatus === "delivered") return "This order has been delivered, so its delivery day and address stay as they were.";
  if (deliveryStatus === "dispatched" || so.fulfilment === "loaded") return "This order has been shipped, so its delivery day and address stay as they were.";
  return null;
}

/**
 * Changes an order's lines, prices and delivery details. Stock follows the change: more of a
 * product takes from the shelf (or waits), less gives back what was reserved, then waiting orders
 * get any stock that came free.
 *
 * So does the money on a paid order: costing more, the difference is still to pay; costing less, what
 * was paid beyond the new total becomes store credit (`creditedCents`). `by`: the staff member.
 */
export async function updateStaffOrder(db: DB, salesOrderId: string, input: Omit<StaffOrderInput, "customerId">, today: string, by: string | null = null) {
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so) throw new UserError("Order not found.");
  const [delivery] = so.deliveryOrderId ? await db.select().from(orders).where(eq(orders.id, so.deliveryOrderId)).limit(1) : [];
  const blocked = editBlocker(so);
  if (blocked) throw new UserError(blocked);
  const locked = deliveryLocked(so, delivery?.status ?? null);
  const pickup = !!input.pickup;
  if (
    locked &&
    (input.deliveryDate !== so.deliveryDate ||
      input.address.trim() !== so.address ||
      input.windowStartMin !== so.windowStartMin ||
      input.windowEndMin !== so.windowEndMin ||
      pickup !== so.pickup)
  )
    throw new UserError(locked);
  // Keeping the date an order already had is fine even if that day has passed (e.g. a failed delivery being fixed).
  const lines = check({ ...input, customerId: so.customerId }, input.deliveryDate === so.deliveryDate ? input.deliveryDate : today);

  const result = await db.transaction(async (t) => {
    const tx = t as unknown as DB;
    // Payments can arrive while the order is being changed: what's been paid is read again, locked.
    const [now] = await tx.select().from(salesOrders).where(eq(salesOrders.id, so.id)).for("update");
    const { creditAppliedCents, paymentStatus, totalCents } = now;
    const blockedNow = editBlocker(now);
    if (blockedNow) throw new UserError(blockedNow);
    const old = await tx.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id));
    const byId = await productsFor(tx, [...new Set([...lines.map((l) => l.productId), ...old.flatMap((o) => (o.productId ? [o.productId] : []))])]);
    const freed: string[] = [];
    const ref = { id: so.id, number: so.number, note: "Order changed" };
    const kept: { qty: number; unitPriceCents: number; gst: boolean }[] = [];
    const stocked = new Map(lines.map((l) => [l.productId, stockLine(byId.get(l.productId)!, l)]));

    // Lines that went or got smaller: waiting units go first, then reserved ones back on the shelf.
    for (const o of old) {
      const next = o.productId ? stocked.get(o.productId) : undefined;
      if (!o.productId || !next) {
        if (o.productId) {
          await returnStock(tx, o.productId, o.qty - o.backorderQty, ref);
          freed.push(o.productId);
        }
        await tx.delete(salesOrderItems).where(eq(salesOrderItems.id, o.id));
        continue;
      }
      let backorderQty = o.backorderQty;
      if (next.qty < o.qty) {
        const less = o.qty - next.qty;
        const fromWaiting = Math.min(backorderQty, less);
        backorderQty -= fromWaiting;
        await returnStock(tx, o.productId, less - fromWaiting, ref);
        if (less - fromWaiting > 0) freed.push(o.productId);
      } else if (next.qty > o.qty) {
        backorderQty += (await reserveStock(tx, o.productId, next.qty - o.qty, ref)).short;
      }
      await tx
        .update(salesOrderItems)
        .set({ ...next, backorderQty })
        .where(eq(salesOrderItems.id, o.id));
      kept.push(chargedLine({ ...next, gst: o.gst }));
    }
    // New lines.
    for (const l of lines.filter((l) => !old.some((o) => o.productId === l.productId))) {
      const p = byId.get(l.productId)!;
      const line = stocked.get(l.productId)!;
      const { short } = await reserveStock(tx, l.productId, line.qty, ref);
      await tx.insert(salesOrderItems).values({ ...snapshot(p), salesOrderId: so.id, productId: l.productId, ...line, backorderQty: short });
      kept.push(chargedLine({ ...line, gst: p.gst }));
    }

    // A promotion code used on it still counts: the same percentage of the goods as they are now, or the same amount.
    const goodsCents = kept.reduce((t, l) => t + l.qty * l.unitPriceCents, 0);
    const totals = orderTotals(kept, input.deliveryFeeCents, discountAfterChange(so, goodsCents));
    // Paid online: how much is written down before the total it was paid for changes.
    const received = now.paidCents + (totals.totalCents !== totalCents ? await recordOnline(tx, now) : 0);
    const covered = creditAppliedCents + received;
    // More was paid than it now costs: the rest is theirs to spend, as store credit.
    const paidCents = Math.min(received, totals.totalCents);
    if (received > paidCents) await paymentsToCredit(tx, now, received - paidCents, by);
    const dateChanged = input.deliveryDate !== so.deliveryDate;
    const [customer] = await tx.select({ paymentTerms: customers.paymentTerms }).from(customers).where(eq(customers.id, so.customerId)).limit(1);
    await tx
      .update(salesOrders)
      .set({
        ...totals,
        paidCents,
        deliveryDate: input.deliveryDate,
        recipient: input.recipient.trim(),
        phone: input.phone,
        address: input.address.trim(),
        instructions: input.instructions,
        windowStartMin: input.windowStartMin,
        windowEndMin: input.windowEndMin,
        pickup,
        notes: input.notes,
        // A tax invoice changed after it was issued: flagged for Xero if it went there already.
        ...(so.invoiceStatus === "final" ? { invoiceChangedAt: new Date() } : {}),
        ...(dateChanged && so.paymentMethod === "invoice" && customer ? { dueDate: shiftDate(input.deliveryDate, dueIn[customer.paymentTerms]) } : {}),
        // Off the van again (new day, or a failed drop being sent again): back to packed in the warehouse.
        ...(so.fulfilment === "loaded" && (dateChanged || delivery?.status === "failed") ? { fulfilment: "packed" as const } : {}),
        // Paid in full by store credit and payments (or nothing to pay after a promotion code), and now costs more: the difference is still to pay.
        ...(covered >= totalCents && totals.totalCents > covered && paymentStatus === "paid" ? { paymentStatus: "unpaid" as const, paidAt: null } : {}),
        // Now no more than what has been paid: nothing left to pay.
        ...((covered > 0 || totals.discountCents > 0) && covered >= totals.totalCents && paymentStatus === "unpaid" ? { paymentStatus: "paid" as const, paidAt: new Date() } : {}),
      })
      .where(eq(salesOrders.id, so.id));
    // Now cheaper than the credit used on it: the extra credit goes back to the customer.
    if (covered > totals.totalCents) await releaseOrderCredit(tx, { ...so, creditAppliedCents }, totals.totalCents - paidCents, "Order reduced", by);

    // The delivery follows: new day or address takes it off any planned route until it's re-planned.
    // Turned into a pickup: off any route it was on (it stays in the warehouse from now on).
    let regeocode = false;
    if (delivery) {
      const addressChanged = delivery.address !== input.address.trim();
      const offRoute = dateChanged || (pickup && !delivery.pickup);
      if (offRoute) await tx.delete(routeStops).where(and(eq(routeStops.orderId, delivery.id), eq(routeStops.status, "pending")));
      await tx
        .update(orders)
        .set({
          deliveryDate: input.deliveryDate,
          phone: input.phone,
          address: input.address.trim(),
          windowStartMin: input.windowStartMin,
          windowEndMin: input.windowEndMin,
          demand: Math.max(1, [...stocked.values()].reduce((n, l) => n + l.qty, 0)),
          notes: [input.recipient.trim() && `${pickup ? "Collected by" : "Deliver to"} ${input.recipient.trim()}`, input.instructions].filter(Boolean).join(" · ") || null,
          pickup,
          updatedAt: new Date(),
          ...(addressChanged ? { lat: null, lng: null, geocodeStatus: "pending" as const, geocodeLabel: null, suburb: null, postcode: null } : {}),
          ...(offRoute || delivery.status === "failed" ? { status: "pending" as const, driverId: null } : {}),
        })
        .where(eq(orders.id, delivery.id));
      // A pickup isn't located: it never goes on the map.
      regeocode = addressChanged && !pickup;
    }
    const filled = await fillWaiting(tx, freed);
    return { filled, regeocode, previousDate: so.deliveryDate, creditedCents: Math.max(0, covered - totals.totalCents) };
  });
  return { ...result, deliveryOrderId: delivery?.id ?? null };
}

/** How far back a missed delivery day still counts as something to sort out. */
export const MISSED_LOOKBACK_DAYS = 60;

/**
 * Confirmed orders whose delivery day has passed without being delivered: never planned, never
 * sent, or the drop failed. Without this they drop off the open list two days later, unnoticed.
 */
export function missedDelivery(today: string) {
  return and(
    eq(salesOrders.status, "confirmed"),
    lt(salesOrders.deliveryDate, today),
    gte(salesOrders.deliveryDate, shiftDate(today, -MISSED_LOOKBACK_DAYS)),
    sql`not exists (select 1 from ${orders} d where d.id = ${salesOrders.deliveryOrderId} and d.status = 'delivered')`,
  );
}

/**
 * A delivery moved to another day takes its shop order along: same day, an invoice due date
 * counted from the new day, and goods that were on the van
 * are back in the warehouse as packed.
 */
export async function followDeliveryDate(db: DB, deliveryOrderId: string, date: string) {
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.deliveryOrderId, deliveryOrderId)).limit(1);
  if (!so || so.deliveryDate === date) return;
  const [customer] = await db.select({ paymentTerms: customers.paymentTerms }).from(customers).where(eq(customers.id, so.customerId)).limit(1);
  await db
    .update(salesOrders)
    .set({
      deliveryDate: date,
      ...(so.paymentMethod === "invoice" && customer ? { dueDate: shiftDate(date, dueIn[customer.paymentTerms]) } : {}),
      ...(so.fulfilment === "loaded" ? { fulfilment: "packed" as const } : {}),
    })
    .where(eq(salesOrders.id, so.id));
}

/**
 * Moves shop orders to another delivery day, with their delivery: off any route that hasn't been
 * driven, back in the planner's queue. Delivered orders, and ones on a van out today, stay put.
 * Returns how many moved, why the others didn't, and new deliveries that still need locating.
 */
export async function moveSalesToDay(db: DB, ids: string[], date: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError("Choose a delivery date.");
  if (date < today) throw new UserError("The delivery date can't be in the past.");
  const rows = await db
    .select({ so: salesOrders, delivery: orders, customer: customers })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .leftJoin(orders, eq(orders.id, salesOrders.deliveryOrderId))
    .where(inArray(salesOrders.id, ids.slice(0, 500)));
  let moved = 0;
  const skipped: string[] = [];
  const created: string[] = [];
  for (const { so, delivery, customer } of rows) {
    if (so.status !== "confirmed") {
      skipped.push(so.number);
      continue;
    }
    if (delivery?.status === "delivered") {
      skipped.push(so.number);
      continue;
    }
    // On a van that's out today: the driver still has it.
    if (delivery?.status === "dispatched" && delivery.deliveryDate >= today) {
      skipped.push(so.number);
      continue;
    }
    if (delivery && delivery.deliveryDate !== date) {
      const [clash] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.orderNumber, delivery.orderNumber), eq(orders.deliveryDate, date), ne(orders.id, delivery.id)))
        .limit(1);
      if (clash) {
        skipped.push(so.number);
        continue;
      }
    }
    await db.transaction(async (t) => {
      const tx = t as unknown as DB;
      if (delivery) {
        await tx.delete(routeStops).where(and(eq(routeStops.orderId, delivery.id), eq(routeStops.status, "pending")));
        await tx.update(orders).set({ deliveryDate: date, status: "pending", driverId: null, updatedAt: new Date() }).where(eq(orders.id, delivery.id));
        await followDeliveryDate(tx, delivery.id, date);
      } else {
        await tx
          .update(salesOrders)
          .set({
            deliveryDate: date,
            ...(so.paymentMethod === "invoice" ? { dueDate: shiftDate(date, dueIn[customer.paymentTerms]) } : {}),
            ...(so.fulfilment === "loaded" ? { fulfilment: "packed" as const } : {}),
          })
          .where(eq(salesOrders.id, so.id));
        const id = await createDeliveryOrder(tx, { ...so, deliveryDate: date }, customer);
        if (id) created.push(id);
      }
    });
    moved++;
  }
  return { moved, skipped, created, previousDates: [...new Set(rows.map((r) => r.so.deliveryDate))] };
}
