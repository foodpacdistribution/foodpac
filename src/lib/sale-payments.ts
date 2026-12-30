import "server-only";
import { and, asc, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customerReturns, type SalePaymentMethod, salesOrders, salesPayments, users } from "./db/schema";
import { postCredit } from "./credit";
import { amountDue, aud, awaitingCard, SALE_PAYMENT_METHOD } from "./money";
import { getSettings, UserError } from "./planning";
import { todayIn } from "./time";

// Payments received for orders paid by bank transfer or on account, in parts or in full. The order
// keeps the sum (paid_cents) and turns "paid" once payments and store credit cover its total. Card
// orders are Stripe's: nothing is recorded here for them until staff change a paid one's total. What
// was paid online is then written down as a payment (recordOnline), so the difference can be worked out.

/** What's left to pay on an unpaid order, in SQL (money.ts amountDue). */
export const dueSql = sql<number>`greatest(0, ${salesOrders.totalCents} - ${salesOrders.creditAppliedCents} - ${salesOrders.paidCents})`;

/** Not a card order still waiting for Stripe (money.ts awaitingCard), in SQL. */
export const notAwaitingCard = () => or(ne(salesOrders.paymentMethod, "card"), gt(salesOrders.paidCents, 0));

type Order = typeof salesOrders.$inferSelect;
type Payment = typeof salesPayments.$inferSelect;

/** How a payment made online is marked, to tell it from a card payment staff recorded. */
const onlineRef = (so: Pick<Order, "stripeSessionId">) => `Stripe ${so.stripeSessionId ?? ""}`.trim().slice(0, 100);

/** Whether a payment on a card order is the one made online (refunded through Stripe, never removed by hand). */
export const paidOnline = (so: Pick<Order, "paymentMethod" | "stripeSessionId">, p: Pick<Payment, "method" | "reference">) =>
  so.paymentMethod === "card" && p.method === "card" && p.reference === onlineRef(so);

/**
 * Writes down what a card order was paid online, as a payment on the day it was made. For an order
 * that's marked paid with nothing on record, in the caller's transaction with the order locked.
 * Returns how much; the caller adds it to paid_cents.
 */
export async function recordOnline(tx: DB, so: Order) {
  const cents = so.paymentMethod === "card" && so.paymentStatus === "paid" ? amountDue(so) : 0;
  if (cents <= 0) return 0;
  const at = so.paidAt ?? so.createdAt;
  const { timezone } = await getSettings(tx);
  await tx.insert(salesPayments).values({ salesOrderId: so.id, paidOn: todayIn(timezone, at), amountCents: cents, method: "card", reference: onlineRef(so), createdAt: at });
  return cents;
}

const withNote = (p: Payment, note: string) => [p.notes, note].filter(Boolean).join(" · ").slice(0, 500);

/**
 * An order now costs less than what was paid for it: `cents` of its payments become store credit,
 * the newest first. In the caller's transaction, with the order locked; the caller takes it off
 * paid_cents. Refused once goods have come back on a return: they'd be paid back twice.
 */
export async function paymentsToCredit(tx: DB, so: Order, cents: number, by: string | null) {
  const [back] = await tx
    .select({ number: customerReturns.returnNumber })
    .from(customerReturns)
    .where(and(eq(customerReturns.salesOrderId, so.id), ne(customerReturns.status, "cancelled")))
    .limit(1);
  if (back) throw new UserError(`This order has a customer return (${back.number}), so it can't be changed to less than what was paid: the customer could be paid back twice. Use a customer return for anything else.`);
  let left = cents;
  for (const p of await livePayments(tx, so.id)) {
    if (left <= 0) break;
    const m = Math.min(left, p.amountCents);
    left -= m;
    const notes = withNote(p, `${aud(m)} turned into store credit: order reduced`);
    await tx
      .update(salesPayments)
      .set(m === p.amountCents ? { notes, voidedAt: new Date(), voidedBy: by } : { notes, amountCents: p.amountCents - m })
      .where(eq(salesPayments.id, p.id));
  }
  await postCredit(tx, { customerId: so.customerId, type: "return_credit", amount: cents / 100, sourceType: "sales_order", sourceId: so.id, sourceNumber: so.number, description: "Order reduced: paid amount kept as credit", by });
}

/** An order's payments that still count, newest first. */
const livePayments = (tx: DB, salesOrderId: string) =>
  tx
    .select()
    .from(salesPayments)
    .where(and(eq(salesPayments.salesOrderId, salesOrderId), isNull(salesPayments.voidedAt)))
    .orderBy(desc(salesPayments.paidOn), desc(salesPayments.createdAt));

/**
 * A card order being cancelled: what was paid online comes off its payments, as Stripe gives it
 * back. Returns how much that was, or null when nothing was written down (a paid order never
 * changed). In the caller's transaction, with the order locked.
 */
export async function takeOffOnline(tx: DB, so: Order, by: string | null) {
  const online = (await livePayments(tx, so.id)).filter((p) => paidOnline(so, p));
  if (!online.length) return null;
  for (const p of online)
    await tx
      .update(salesPayments)
      .set({ voidedAt: new Date(), voidedBy: by, notes: withNote(p, "Order cancelled") })
      .where(eq(salesPayments.id, p.id));
  const cents = online.reduce((t, p) => t + p.amountCents, 0);
  await tx.update(salesOrders).set({ paidCents: so.paidCents - cents }).where(eq(salesOrders.id, so.id));
  return cents;
}

export type PaymentInput = { amountCents: number; method: SalePaymentMethod; paidOn: string; reference?: string | null; notes?: string | null };

/** Locks the order, so two payments recorded at the same moment can't both see the old balance. */
async function lock(tx: DB, salesOrderId: string) {
  const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
  if (!so) throw new UserError("Order not found.");
  return so;
}

/** Records money received. Without an amount: everything still due. Returns the order as it now is. */
export async function recordPayment(db: DB, salesOrderId: string, input: Omit<PaymentInput, "amountCents"> & { amountCents?: number }, today: string, by: string | null) {
  if (!(input.method in SALE_PAYMENT_METHOD)) throw new UserError("Choose how it was paid.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn)) throw new UserError("Enter the date it was paid.");
  if (input.paidOn > today) throw new UserError("The payment date can't be in the future.");
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const so = await lock(tx, salesOrderId);
    if (so.status === "cancelled") throw new UserError("This order is cancelled.");
    if (awaitingCard(so)) throw new UserError("Card orders are paid through Stripe.");
    if (so.paymentStatus !== "unpaid") throw new UserError("This order is already paid.");
    const due = amountDue(so);
    const amountCents = input.amountCents ?? due;
    if (!Number.isInteger(amountCents) || (amountCents <= 0 && due > 0)) throw new UserError("Enter the amount received.");
    if (amountCents > due) throw new UserError(`That's more than the ${aud(due)} still due on this order.`);
    if (amountCents > 0)
      await tx.insert(salesPayments).values({
        salesOrderId: so.id,
        paidOn: input.paidOn,
        amountCents,
        method: input.method,
        reference: input.reference?.trim().slice(0, 100) || null,
        notes: input.notes?.trim().slice(0, 500) || null,
        createdBy: by,
      });
    const [updated] = await tx
      .update(salesOrders)
      .set({ paidCents: so.paidCents + amountCents, ...(amountCents === due ? { paymentStatus: "paid" as const, paidAt: new Date() } : {}) })
      .where(eq(salesOrders.id, so.id))
      .returning();
    return updated;
  });
}

/** Removes a payment recorded by mistake (it stays on record as removed); the order owes that much again. */
export async function voidPayment(db: DB, paymentId: string, by: string | null) {
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [p] = await tx.select().from(salesPayments).where(eq(salesPayments.id, paymentId)).limit(1);
    if (!p) throw new UserError("Payment not found.");
    const so = await lock(tx, p.salesOrderId);
    if (paidOnline(so, p)) throw new UserError("This was paid online. To give it back, cancel the order.");
    const [gone] = await tx.update(salesPayments).set({ voidedAt: new Date(), voidedBy: by }).where(and(eq(salesPayments.id, p.id), isNull(salesPayments.voidedAt))).returning();
    if (!gone) throw new UserError("This payment has already been removed.");
    const paidCents = so.paidCents - p.amountCents;
    const [updated] = await tx
      .update(salesOrders)
      .set({ paidCents, ...(amountDue({ ...so, paidCents }) > 0 && so.paymentStatus === "paid" ? { paymentStatus: "unpaid" as const, paidAt: null } : {}) })
      .where(eq(salesOrders.id, so.id))
      .returning();
    return { payment: gone, order: updated };
  });
}

/** An order's payments, oldest first, removed ones included. */
export async function paymentsFor(db: DB, salesOrderId: string) {
  const rows = await db
    .select({ p: salesPayments, by: users.name })
    .from(salesPayments)
    .leftJoin(users, eq(users.id, salesPayments.createdBy))
    .where(eq(salesPayments.salesOrderId, salesOrderId))
    .orderBy(asc(salesPayments.paidOn), asc(salesPayments.createdAt));
  return rows.map((r) => ({ ...r.p, by: r.by }));
}
