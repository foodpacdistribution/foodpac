import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DB } from "./db";
import { type SalePaymentMethod, salesOrders, salesPayments, users } from "./db/schema";
import { amountDue, aud, SALE_PAYMENT_METHOD } from "./money";
import { UserError } from "./planning";

// Payments received for orders paid by bank transfer or on account, in parts or in full. The order
// keeps the sum (paid_cents) and turns "paid" once payments and store credit cover its total. Card
// orders are Stripe's: nothing is recorded here for them.

/** What's left to pay on an unpaid order, in SQL (money.ts amountDue). */
export const dueSql = sql<number>`greatest(0, ${salesOrders.totalCents} - ${salesOrders.creditAppliedCents} - ${salesOrders.paidCents})`;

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
    if (so.paymentMethod === "card") throw new UserError("Card orders are paid through Stripe.");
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
