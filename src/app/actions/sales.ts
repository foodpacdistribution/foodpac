"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attempt } from "@/lib/action";
import { assertUser, PIPELINE, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { applyCreditToOrder, releaseOrderCredit } from "@/lib/credit";
import { assertMayServe, takeOn } from "@/lib/rep-scope";
import { linkExchangeOrder } from "@/lib/customer-returns";
import { orderConfirmed, sendInvoice } from "@/lib/notify";
import { customers, orderRefunds, type FulfilmentStatus, orders, type PaymentMethod, type SalePaymentMethod, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { amountDue, aud, awaitingCard, parseDollars } from "@/lib/money";
import { linkQuoteToOrder, quoteForOrder } from "@/lib/quotes";
import { createStaffOrder, moveSalesToDay, updateStaffOrder } from "@/lib/staff-orders";
import { inputToMinutes, todayIn } from "@/lib/time";
import { isRealDate, prettyDate } from "@/lib/dates";
import { cancelAndRefund, sendRefund } from "@/lib/refunds";
import { notAwaitingCard, recordPayment, voidPayment } from "@/lib/sale-payments";
import { getSettings, UserError } from "@/lib/planning";
import { heldSales } from "@/lib/holds";
import { reportError } from "@/lib/report-error";
import { confirmOrder, daysFor, deliveryDates, pickupAddress } from "@/lib/shop";
import { pruneEmptyRoutes } from "@/lib/shipments";
import { fillWaiting, returnStock } from "@/lib/stock-allocation";
import type { DB } from "@/lib/db";
import { geocodeOrderIds } from "@/lib/sync";
import { markDeliveredByOffice } from "@/lib/office-delivery";
import { invoiceNo } from "@/lib/doc-numbers";
import { declineBackOrder, deliverBackOrder, splitBackOrder, splitWaiting } from "@/lib/back-orders";
import { editSummary, logOrder, orderSnapshot } from "@/lib/order-log";

function revalidate(id?: string) {
  revalidatePath("/admin/sales");
  if (id) revalidatePath(`/admin/sales/${id}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/invoices");
  revalidatePath("/admin");
}

async function load(id: string) {
  await assertUser(STAFF);
  const db = await getDb();
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so) throw new UserError("Order not found.");
  return { db, so };
}

/** Accept a pending order without waiting for card payment (e.g. paid over the phone). Sends it to the planner. */
export async function confirmSale(id: string) {
  return attempt(async () => {
    const { db, so } = await load(id);
    const user = await assertUser(STAFF);
    if (so.status !== "pending") throw new UserError("Only pending orders can be confirmed.");
    await confirmOrder(db, id);
    await logOrder(db, id, user.id, "confirmed");
    after(() => orderConfirmed(id, { office: false }));
    const [after_] = await db.select({ d: salesOrders.deliveryOrderId }).from(salesOrders).where(eq(salesOrders.id, id));
    if (after_?.d) {
      const deliveryId = after_.d;
      after(async () => geocodeOrderIds(await getDb(), [deliveryId]));
    }
    revalidate(id);
    return { message: "Order confirmed and sent to the planner" };
  });
}

/**
 * A pending order now paid in full by bank transfer (a customer who must pay first): it goes ahead
 * as if confirmed by hand, delivery and confirmation email included. Says whether it did.
 */
async function confirmIfPaid(db: DB, id: string) {
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so || so.status !== "pending" || so.paymentMethod === "card" || so.paymentStatus !== "paid") return false;
  await confirmOrder(db, id);
  after(() => orderConfirmed(id, { office: false }));
  const [now] = await db.select({ d: salesOrders.deliveryOrderId }).from(salesOrders).where(eq(salesOrders.id, id));
  if (now?.d) {
    const deliveryId = now.d;
    after(async () => geocodeOrderIds(await getDb(), [deliveryId]));
  }
  return true;
}

/** Emails (or re-emails) the tax invoice with the customer's statement of account. */
export async function emailSaleInvoice(id: string) {
  return attempt(async () => {
    const { db, so } = await load(id);
    const user = await assertUser(STAFF);
    const r = await sendInvoice(db, id);
    if (!r.sent) throw new UserError(r.reason);
    await logOrder(db, id, user.id, "invoice_emailed", r.to);
    revalidate(id);
    return { message: `Invoice ${invoiceNo(so.number)} emailed to ${r.to}` };
  });
}

/** What happened to each order of a batch: how many went through, and why the others didn't. */
export type BatchResult = { done: number; failed: { number: string; reason: string }[] };

/** One step over several orders: an order that can't is reported and doesn't stop the rest. */
async function each(ids: string[], step: (db: DB, so: typeof salesOrders.$inferSelect) => Promise<void>): Promise<BatchResult> {
  const db = await getDb();
  const rows = await db.select().from(salesOrders).where(inArray(salesOrders.id, ids));
  const place = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
  const result: BatchResult = { done: 0, failed: [] };
  for (const so of rows) {
    try {
      await step(db, so);
      result.done++;
      revalidatePath(`/portal/orders/${so.id}`);
    } catch (err) {
      if (!(err instanceof UserError)) {
        console.error(err);
        await reportError(err, { area: "Invoices", detail: `Order ${so.number}` });
      }
      result.failed.push({ number: so.number, reason: err instanceof UserError ? err.message : "Something went wrong. Please try again." });
    }
  }
  revalidate();
  return result;
}

/** How many invoices emailMany takes: the list sends a few at a time, so it can show progress. */
const EMAILS_PER_CALL = 5;

/**
 * Emails several tax invoices, never one that has already been emailed (the order's own page
 * sends those again), so a batch that's retried doesn't write to a customer twice.
 */
export async function emailMany(ids: string[]) {
  return attempt<BatchResult>(async () => {
    const user = await assertUser(STAFF);
    let first = true;
    return {
      data: await each(ids.slice(0, EMAILS_PER_CALL), async (db, so) => {
        if (so.invoiceSentAt) return;
        // Resend takes two emails a second.
        if (!first) await new Promise((r) => setTimeout(r, 600));
        first = false;
        const r = await sendInvoice(db, so.id);
        if (!r.sent) throw new UserError(r.reason);
        await logOrder(db, so.id, user.id, "invoice_emailed", r.to);
      }),
    };
  });
}

/**
 * Sets the date printed on an order's tax invoice (and used by the Sales Report and Xero), or with
 * null puts it back to the order day.
 */
export async function setInvoiceDate(id: string, date: string | null) {
  return attempt(async () => {
    const { db, so } = await load(id);
    const user = await assertUser(STAFF);
    if (so.status === "cancelled") throw new UserError("This order is cancelled.");
    if (so.invoiceStatus !== "final") throw new UserError("This order has no tax invoice yet.");
    if (date !== null && !isRealDate(date)) throw new UserError("Choose the invoice date.");
    await db
      .update(salesOrders)
      .set({ invoiceDate: date, invoiceChangedAt: new Date() })
      .where(eq(salesOrders.id, id));
    await logOrder(db, id, user.id, "invoice_date", date ?? "order day");
    revalidate(id);
    revalidatePath("/admin/reports");
    revalidatePath(`/portal/orders/${id}`);
    return { message: date ? `Invoice date set to ${prettyDate(date, { day: "numeric", month: "short", year: "numeric" })}` : "Invoice date is the order day again" };
  });
}

/** Pays (part of) an unpaid order with the customer's store credit. */
export async function applyOrderCredit(id: string, amount: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const { db } = await load(id);
    const cents = parseDollars(String(amount ?? "").trim());
    if (!cents) throw new UserError("Enter how much credit to use.");
    const used = await db.transaction(async (tx) => applyCreditToOrder(tx as unknown as DB, id, cents, user.id));
    await logOrder(db, id, user.id, "credit_applied", aud(used));
    revalidate(id);
    revalidatePath("/admin/customers");
    return { message: `${aud(used)} store credit used on this order` };
  });
}

/** Records money received for an order: all that's due, or part of it. */
export async function addSalePayment(id: string, p: { amount: string; method: SalePaymentMethod; paidOn: string; reference: string; notes: string }) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const { db } = await load(id);
    const cents = parseDollars(String(p.amount ?? "").trim());
    if (!cents) throw new UserError("Enter the amount received.");
    const today = todayIn((await getSettings(db)).timezone);
    const so = await recordPayment(db, id, { amountCents: cents, method: p.method, paidOn: String(p.paidOn ?? ""), reference: String(p.reference ?? ""), notes: String(p.notes ?? "") }, today, user.id);
    const confirmed = await confirmIfPaid(db, id);
    revalidate(id);
    revalidatePath("/portal", "layout");
    if (confirmed) return { message: "Payment recorded. The order is paid in full, confirmed and sent for delivery." };
    return { message: so.paymentStatus === "paid" ? "Payment recorded. The order is paid in full." : `Payment recorded. ${aud(amountDue(so))} still to pay.` };
  });
}

/** Takes back a payment recorded by mistake. */
export async function removeSalePayment(paymentId: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const { payment, order } = await voidPayment(await getDb(), String(paymentId), user.id);
    revalidate(order.id);
    revalidatePath("/portal", "layout");
    return { message: `Payment of ${aud(payment.amountCents)} removed` };
  });
}

/** Marks an order paid in full (a payment of all that's due), or one marked paid without a payment on record unpaid again. */
export async function markPaid(id: string, paid: boolean) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const { db, so } = await load(id);
    if (so.status === "cancelled") throw new UserError("This order is cancelled.");
    if (so.paymentMethod === "card" && !paid) throw new UserError("Card payments are refunded by cancelling the order.");
    if (!paid && so.paidCents > 0) throw new UserError("Remove the payment recorded on this order instead.");
    if (paid && !awaitingCard(so)) {
      const today = todayIn((await getSettings(db)).timezone);
      await recordPayment(db, id, { method: "bank_transfer", paidOn: today }, today, user.id);
      if (await confirmIfPaid(db, id)) {
        revalidate(id);
        return { message: "Marked as paid, confirmed and sent for delivery" };
      }
    } else {
      await db
        .update(salesOrders)
        .set(paid ? { paymentStatus: "paid", paidAt: new Date() } : { paymentStatus: "unpaid", paidAt: null })
        .where(eq(salesOrders.id, id));
      await logOrder(db, id, user.id, paid ? "marked_paid" : "marked_unpaid");
    }
    revalidate(id);
    return { message: paid ? "Marked as paid" : "Marked as unpaid" };
  });
}

/** Marks several orders as paid at once, each with a payment of what was due. Cancelled orders and card orders not paid yet are skipped. */
export async function markManyPaid(ids: string[]) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const today = todayIn((await getSettings(db)).timezone);
    const rows = await db
      .select({ id: salesOrders.id })
      .from(salesOrders)
      .where(and(inArray(salesOrders.id, ids.slice(0, 500)), ne(salesOrders.status, "cancelled"), notAwaitingCard(), eq(salesOrders.paymentStatus, "unpaid")));
    let done = 0;
    for (const r of rows) {
      try {
        await recordPayment(db, r.id, { method: "bank_transfer", paidOn: today }, today, user.id);
        await confirmIfPaid(db, r.id);
        done++;
      } catch (err) {
        // Paid or cancelled by someone else in the meantime: nothing to do for it.
        if (!(err instanceof UserError)) throw err;
      }
    }
    revalidate();
    return { message: `${done} order${done === 1 ? "" : "s"} marked as paid` };
  });
}

/** Shipping: "loaded" = shipped (on its way), "new" = not shipped yet (undo). Several orders at once from the list. */
export async function setFulfilment(ids: string[], status: FulfilmentStatus) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (!["new", "picking", "packed", "loaded"].includes(status)) throw new UserError("Unknown status.");
    const db = await getDb();
    // Locked customers' orders stay in the warehouse; the rest of the ticked ones still go.
    const held = status === "loaded" ? await heldSales(db, ids) : [];
    if (held.length) {
      ids = ids.filter((id) => !held.some((h) => h.id === id));
      if (!ids.length) throw new UserError(`Account locked, can't ship: ${held.map((h) => `${h.number} (${h.customer})`).join(", ")}. Unlock the customer first.`);
    }
    // Shipped: goods still waiting for stock didn't go, so they come off onto back orders.
    const split = status === "loaded" ? await splitWaiting(db, ids, user.id) : null;
    const rows = await db
      .update(salesOrders)
      .set({ fulfilment: status })
      .where(and(inArray(salesOrders.id, ids.slice(0, 500)), eq(salesOrders.status, "confirmed")))
      .returning({ id: salesOrders.id });
    if (status === "loaded" || status === "new") await logOrder(db, rows.map((r) => r.id), user.id, status === "loaded" ? "shipped" : "unshipped");
    revalidate(ids.length === 1 ? ids[0] : undefined);
    return { message: status === "loaded" ? `${rows.length} order${rows.length === 1 ? "" : "s"} marked shipped${held.length ? ` · not shipped, account locked: ${held.map((h) => h.number).join(", ")}` : ""}${splitNote(split)}` : `${rows.length} order${rows.length === 1 ? "" : "s"} updated` };
  });
}

/** The office marks orders delivered (no signature; the customer isn't emailed). */
export async function markSalesDelivered(ids: string[]) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    // Delivered: what was still waiting for stock didn't go, so it comes off onto back orders.
    const split = await splitWaiting(db, ids, user.id);
    const r = await markDeliveredByOffice(db, ids, user.id);
    for (const id of ids.slice(0, 50)) revalidatePath(`/portal/orders/${id}`);
    revalidate(ids.length === 1 ? ids[0] : undefined);
    revalidatePath("/admin/shipments");
    revalidatePath("/driver", "layout");
    if (!r.done) throw new UserError(r.skipped.length === 1 ? r.skipped[0].reason : `None marked delivered: ${r.skipped.map((x) => `${x.number} (${x.reason})`).join(", ")}`);
    const rest = r.skipped.length ? ` · not marked: ${r.skipped.map((x) => `${x.number} (${x.reason})`).join(", ")}` : "";
    return { message: `${r.done} order${r.done === 1 ? "" : "s"} marked delivered${rest}${splitNote(split)}` };
  });
}

/** " · waiting goods moved to back order SO-10057 (from SO-10054)", and any that stayed on. */
function splitNote(r: Awaited<ReturnType<typeof splitWaiting>> | null) {
  if (!r) return "";
  const made = r.made.length ? ` · waiting goods moved to back order${r.made.length === 1 ? "" : "s"} ${r.made.map((m) => `${m.number} (from ${m.from})`).join(", ")}` : "";
  const kept = r.kept.length ? ` · still on the order: ${r.kept.map((k) => `${k.number} (${k.reason})`).join(", ")}` : "";
  return made + kept;
}

/**
 * Moves goods off an order onto a new back order: everything waiting for stock, or (`pick`) the
 * ticked lines and quantities. Money received beyond what's left moves with them.
 */
export async function splitSale(id: string, pick?: { itemId: string; qty: number }[]) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const clean = pick
      ? pick
          .slice(0, 300)
          .filter((p) => typeof p?.itemId === "string" && /^[0-9a-f-]{36}$/i.test(p.itemId) && Number.isInteger(p.qty) && p.qty > 0)
          .map((p) => ({ itemId: p.itemId, qty: p.qty }))
      : undefined;
    const back = await splitBackOrder(db, id, user.id, clean);
    await logOrder(db, id, user.id, "split", back.number);
    revalidate(id);
    revalidatePath(`/admin/sales/${back.id}`);
    revalidatePath(`/portal/orders/${id}`);
    revalidatePath("/admin/inventory");
    const money = back.paymentStatus === "paid" ? " (already paid)" : back.paidCents + back.creditAppliedCents > 0 ? ` with ${aud(back.paidCents + back.creditAppliedCents)} of what was paid` : "";
    return { message: `${clean ? "Split off" : "Waiting goods moved"} to back order ${back.number}${money}. It's invoiced when it's sent.`, data: { id: back.id } };
  });
}

/** The customer doesn't want a back order: cancelled, and what they paid for it becomes store credit. */
export async function cancelBackOrder(id: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const r = await declineBackOrder(db, id, user.id);
    await logOrder(db, id, user.id, "back_order_cancelled", r.creditCents > 0 ? `${aud(r.creditCents)} to store credit` : null);
    revalidate(id);
    revalidatePath("/admin/customers");
    revalidatePath("/admin/inventory");
    revalidatePath("/portal", "layout");
    return { message: r.creditCents > 0 ? `Back order ${r.so.number} cancelled · ${aud(r.creditCents)} added to the customer's store credit` : `Back order ${r.so.number} cancelled` };
  });
}

/**
 * Sends a back order on a day ("next" = the customer's next delivery day): its tax invoice is
 * issued and it goes to the planner. Anything still waiting for stock is split off first.
 */
export async function sendBackOrder(id: string, date: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const s = await getSettings(db);
    const today = todayIn(s.timezone);
    let day = date;
    if (date === "next") {
      const [c] = await db.select({ deliveryDays: customers.deliveryDays }).from(salesOrders).innerJoin(customers, eq(customers.id, salesOrders.customerId)).where(eq(salesOrders.id, id));
      [day] = deliveryDates(daysFor(s, c ?? null), 1);
      if (!day) throw new UserError("No delivery days are set up. Choose them in Settings → Online shop.");
    }
    const r = await deliverBackOrder(db, id, day, today, user.id);
    await logOrder(db, id, user.id, "back_order_sent", day);
    const deliveryId = r.so.deliveryOrderId;
    if (deliveryId) after(async () => geocodeOrderIds(await getDb(), [deliveryId]));
    revalidate(id);
    revalidatePath(`/portal/orders/${id}`);
    if (r.rest) revalidatePath(`/admin/sales/${r.rest.id}`);
    const rest = r.rest ? ` · still waiting: back order ${r.rest.number}` : "";
    return { message: `${r.so.number} goes out ${prettyDate(day, { weekday: "short", day: "numeric", month: "short" })} with its tax invoice${rest}` };
  });
}

/**
 * Moves orders to another delivery day ("next" = the next delivery day after today's cut-off: each
 * customer's own fixed day when they have one), delivery and all. Also to change the day of an
 * order that hasn't gone yet; the customer sees the new day on their order page.
 */
export async function moveSalesDay(ids: string[], date: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const s = await getSettings(db);
    const today = todayIn(s.timezone);
    const daysBefore = await deliveryDaysOf(db, ids.slice(0, 500));
    // Which day each order goes to.
    const byDay = new Map<string, string[]>();
    if (date === "next") {
      const rows = await db
        .select({ id: salesOrders.id, deliveryDays: customers.deliveryDays })
        .from(salesOrders)
        .innerJoin(customers, eq(customers.id, salesOrders.customerId))
        .where(inArray(salesOrders.id, ids.slice(0, 500)));
      for (const r of rows) {
        const [next] = deliveryDates(daysFor(s, r), 1);
        if (!next) throw new UserError("No delivery days are set up. Choose them in Settings → Online shop.");
        byDay.set(next, [...(byDay.get(next) ?? []), r.id]);
      }
      if (!byDay.size) throw new UserError("Order not found.");
    } else byDay.set(date, ids);
    let moved = 0;
    const skipped: string[] = [];
    for (const [day, dayIds] of byDay) {
      const r = await moveSalesToDay(db, dayIds, day, today);
      moved += r.moved;
      skipped.push(...r.skipped);
      if (r.created.length) after(async () => geocodeOrderIds(await getDb(), r.created));
      await pruneEmptyRoutes(db, r.previousDates);
    }
    for (const [soId, day] of await deliveryDaysOf(db, [...daysBefore.keys()])) {
      const was = daysBefore.get(soId);
      if (was && was !== day) await logOrder(db, soId, user.id, "day_moved", `${was} → ${day}`);
    }
    revalidate(ids.length === 1 ? ids[0] : undefined);
    revalidatePath("/admin/planner");
    if (!moved) throw new UserError(skipped.length ? "These orders can't be moved: they're delivered, cancelled, on a van out today or already on that day." : "Order not found.");
    const days = [...byDay.keys()];
    const day = days.length === 1 ? days[0] : null;
    const to = day ? prettyDate(day, { weekday: "short", day: "numeric", month: "short" }) : "their next delivery day";
    return { message: skipped.length ? `Moved ${moved} order(s) to ${to} · not moved: ${skipped.join(", ")}` : `Moved ${moved} order(s) to ${to}`, data: { day } };
  });
}

/** Each order's delivery day, to note in its history the ones that moved. */
async function deliveryDaysOf(db: DB, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await db.select({ id: salesOrders.id, day: salesOrders.deliveryDate }).from(salesOrders).where(inArray(salesOrders.id, ids));
  return new Map(rows.map((r) => [r.id, r.day]));
}

/** Cancels, gives stock back, removes the delivery from the planner and refunds card payments. */
export async function cancelSale(id: string) {
  return attempt(async () => {
    const { db, so } = await load(id);
    const user = await assertUser(STAFF);
    if (so.status === "cancelled") return { message: "Already cancelled" };
    const r = await cancelAndRefund(db, so, { to: "original", by: user.id });
    await logOrder(db, id, user.id, "cancelled", r.sent === false ? "refund didn't go through" : null);
    revalidate(id);
    return { message: r.sent === null ? "Order cancelled" : r.sent ? "Cancelled and refunded" : "Cancelled, but the refund didn't go through. Send it again on the order." };
  });
}

/** Sends a refund that Stripe couldn't take before. Safe to press twice: it's the same refund. */
export async function resendRefund(salesOrderId: string, refundId: string) {
  return attempt(async () => {
    const { db } = await load(salesOrderId);
    const [r] = await db.select({ id: orderRefunds.id }).from(orderRefunds).where(and(eq(orderRefunds.id, refundId), eq(orderRefunds.salesOrderId, salesOrderId))).limit(1);
    if (!r) throw new UserError("Refund not found.");
    const done = await sendRefund(db, r.id, true);
    revalidate(salesOrderId);
    if (!done.ok) throw new UserError(`The refund didn't go through: ${done.error}`);
    return { message: "Refund sent" };
  });
}

/**
 * Admin only: permanently deletes shop orders (e.g. test orders) with their items and their
 * delivery (stop, photo, signature). Stock goes back on the shelf unless the goods were delivered.
 */
export async function deleteSales(ids: string[]) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (user.role !== "admin") throw new UserError("Only an admin can delete orders.");
    const db = await getDb();
    const rows = await db.select().from(salesOrders).where(inArray(salesOrders.id, ids.slice(0, 500)));
    const dates: string[] = [];
    for (const so of rows) {
      await db.transaction(async (tx) => {
        const [d] = so.deliveryOrderId ? await tx.select().from(orders).where(eq(orders.id, so.deliveryOrderId)).limit(1) : [];
        let returned: (string | null)[] = [];
        if (so.status !== "cancelled" && d?.status !== "delivered") {
          // Only reserved units go back; anything still waiting for stock was never taken.
          const items = await tx.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id));
          for (const it of items) if (it.productId) await returnStock(tx as unknown as DB, it.productId, it.qty - it.backorderQty, { number: so.number, note: "Order deleted", by: user.id });
          returned = items.map((it) => it.productId);
        }
        if (d) {
          dates.push(d.deliveryDate);
          await tx.delete(orders).where(eq(orders.id, d.id));
        }
        if (so.status !== "cancelled") await releaseOrderCredit(tx as unknown as DB, so, 0, "Order deleted", user.id);
        await tx.delete(salesOrders).where(eq(salesOrders.id, so.id));
        await fillWaiting(tx as unknown as DB, returned);
      });
    }
    await pruneEmptyRoutes(db, dates);
    revalidate();
    revalidatePath("/admin/shipments");
    revalidatePath("/admin/products");
    return { message: `Deleted ${rows.length} order${rows.length === 1 ? "" : "s"}` };
  });
}

/** What the order form sends. Checked again on the server (staff-orders.ts). */
export type StaffOrderPayload = {
  customerId: string;
  method: PaymentMethod;
  deliveryDate: string;
  recipient: string;
  phone: string;
  address: string;
  instructions: string;
  windowStart: string;
  windowEnd: string;
  notes: string;
  deliveryFee: string;
  /** The customer collects it from the warehouse: the address, window, instructions and fee sent are ignored. */
  pickup?: boolean;
  /** `qty` and `unitPrice` are per carton for lines ordered `by: "carton"`. */
  lines: { productId: string; qty: number; unitPrice: string; by?: "unit" | "carton" }[];
  emailCustomer: boolean;
  idempotencyKey: string;
  /** New orders: store credit to put towards it, in cents. */
  creditCents?: number;
  /** New orders: the customer return this is the exchange for. */
  exchangeReturnId?: string;
  /** New orders: the quote the customer accepted. */
  quoteId?: string;
};

function parsePayload(p: StaffOrderPayload, s: Parameters<typeof pickupAddress>[0]) {
  const cents = (v: string, what: string) => {
    const n = parseDollars(String(v ?? "").trim() || "0");
    if (n === null) throw new UserError(`${what} must be an amount, e.g. 12.50.`);
    return n;
  };
  const text = (v: string, max: number) => String(v ?? "").trim().slice(0, max) || null;
  // Collected from the warehouse: its address, no time window or instructions, no delivery fee.
  if (p.pickup === true) {
    const at = pickupAddress(s);
    if (!at) throw new UserError("Pickup needs the business address: add it in Settings first.");
    return {
      deliveryDate: String(p.deliveryDate ?? ""),
      recipient: String(p.recipient ?? "").slice(0, 120),
      phone: text(p.phone, 40),
      address: at,
      instructions: null,
      windowStartMin: null,
      windowEndMin: null,
      notes: text(p.notes, 1000),
      deliveryFeeCents: 0,
      pickup: true,
      lines: parseLines(p, cents),
    };
  }
  return {
    deliveryDate: String(p.deliveryDate ?? ""),
    recipient: String(p.recipient ?? "").slice(0, 120),
    phone: text(p.phone, 40),
    address: String(p.address ?? "").slice(0, 300),
    instructions: text(p.instructions, 500),
    windowStartMin: inputToMinutes(text(p.windowStart, 10)),
    windowEndMin: inputToMinutes(text(p.windowEnd, 10)),
    notes: text(p.notes, 1000),
    deliveryFeeCents: cents(p.deliveryFee, "Delivery fee"),
    pickup: false,
    lines: parseLines(p, cents),
  };
}

const parseLines = (p: StaffOrderPayload, cents: (v: string, what: string) => number) =>
  (Array.isArray(p.lines) ? p.lines : []).slice(0, 300).map((l) => ({ productId: String(l.productId), qty: Math.round(Number(l.qty)), unitPriceCents: cents(l.unitPrice, "Price"), by: l.by === "carton" ? ("carton" as const) : ("unit" as const) }));

/**
 * Staff enter an order for a customer (phone, email, or something that's out of stock and has to
 * wait). Sales staff take orders on the spot too, for their own customers; exchanges for customer
 * returns stay with the office.
 */
export async function createOrderForCustomer(p: StaffOrderPayload) {
  return attempt<{ id: string }>(async () => {
    const user = await assertUser(PIPELINE);
    const db = await getDb();
    const s = await getSettings(db);
    const creditCents = Math.max(0, Math.round(Number(p.creditCents) || 0));
    const customerId = String(p.customerId ?? "");
    if (user.role === "sales" && p.exchangeReturnId) throw new UserError("Exchanges for customer returns are entered by the office.");
    await assertMayServe(db, user, customerId);
    const idempotencyKey = String(p.idempotencyKey ?? "").slice(0, 80);
    const quoteId = p.quoteId && /^[0-9a-f-]{36}$/i.test(p.quoteId) ? p.quoteId : null;
    if (quoteId) await quoteForOrder(db, quoteId, customerId, idempotencyKey);
    const so = await createStaffOrder(db, user.id, { ...parsePayload(p, s), customerId, method: p.method, idempotencyKey, creditCents }, todayIn(s.timezone));
    if (quoteId) {
      await linkQuoteToOrder(db, quoteId, so.id);
      revalidatePath("/admin/quotes");
      revalidatePath(`/admin/quotes/${quoteId}`);
    }
    if (p.exchangeReturnId && /^[0-9a-f-]{36}$/i.test(p.exchangeReturnId)) await linkExchangeOrder(db, p.exchangeReturnId, so.id);
    await takeOn(db, user, customerId);
    if (so.deliveryOrderId && !so.pickup) {
      const id = so.deliveryOrderId;
      after(async () => geocodeOrderIds(await getDb(), [id]));
    }
    // A customer who must pay first: the order waits for the money, and the email says how to pay.
    if (p.emailCustomer) after(() => orderConfirmed(so.id, { office: false, awaitingPayment: so.status === "pending" }));
    revalidate(so.id);
    revalidatePath("/admin/products");
    revalidatePath(`/admin/customers/${customerId}`);
    revalidatePath("/", "layout");
    if (so.status === "pending") return { message: `Order ${so.number} placed. It goes ahead once the payment is recorded.`, data: { id: so.id } };
    return { message: `Order ${so.number} placed`, data: { id: so.id } };
  });
}

/** Staff change an order: lines, quantities, prices, delivery details. Stock follows the change. */
export async function updateOrderForCustomer(id: string, p: StaffOrderPayload) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const s = await getSettings(db);
    const before = await orderSnapshot(db, id);
    const r = await updateStaffOrder(db, id, parsePayload(p, s), todayIn(s.timezone), user.id);
    const changed = [before ? editSummary(before, await orderSnapshot(db, id)) : null, r.creditedCents > 0 ? `${aud(r.creditedCents)} to store credit` : null].filter(Boolean).join(" · ");
    await logOrder(db, id, user.id, "edited", changed || null);
    if (r.regeocode && r.deliveryOrderId) {
      const deliveryId = r.deliveryOrderId;
      after(async () => geocodeOrderIds(await getDb(), [deliveryId]));
    }
    await pruneEmptyRoutes(db, [r.previousDate]);
    revalidate(id);
    revalidatePath("/admin/products");
    revalidatePath("/admin/planner");
    revalidatePath("/", "layout");
    return { message: "Order updated" };
  });
}
