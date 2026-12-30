import "server-only";
import { eq } from "drizzle-orm";
import { type DB, getDb } from "./db";
import { getLocale } from "./i18n/server";
import { salesOrders } from "./db/schema";
import { markCardPaid } from "./shop";
import { bindSession, createCheckoutSession, createInlineSession, expireCheckoutSession, getCheckoutSession, notRealMoney, stripeEmbedded, stripeEnabled, type StripeSession } from "./stripe";
import { amountDue } from "./money";
import { FieldError, UserError } from "./planning";
import { refundLatePayment } from "./refunds";
import { reportError } from "./report-error";

/** Return from Stripe: confirm straight away if the payment went through (the webhook may lag or not be set up). Says where the payment stands ("open": not finished). */
export async function confirmCardReturn(salesOrderId: string, sessionId: string) {
  const db = await getDb();
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so || so.stripeSessionId !== sessionId || so.paymentStatus === "paid" || !stripeEnabled()) return null;
  const session = await getCheckoutSession(sessionId);
  if (session.metadata?.sales_order_id === so.id) await settlePayment(db, so.id, session);
  return session.status;
}

/**
 * Marks an order paid by a Checkout, if Stripe really took the money for it: charged (not a test
 * payment), in dollars, and all that was due. Anything else is left unpaid and the office told. The
 * only way an online order becomes paid.
 */
export async function settlePayment(db: DB, salesOrderId: string, session: StripeSession) {
  if (session.payment_status !== "paid") return;
  if (notRealMoney(session)) {
    await reportError(new Error("A test payment was ignored on the live site"), { area: "Online payment", detail: `Order ${salesOrderId}: nobody was charged, so it stays unpaid.` });
    return;
  }
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so) return;
  // Counted already, and the order has cost more since: Stripe saying it again doesn't pay the difference.
  if (so.status !== "cancelled" && so.paidCents > 0) return;
  if (so.status !== "cancelled" && so.paymentStatus !== "paid") {
    const short = (session.amount_total ?? 0) < amountDue(so);
    if (short || (session.currency ?? "aud") !== "aud") {
      await reportError(new Error("A payment doesn't match its order"), { area: "Online payment", detail: `Order ${so.number}: ${session.currency ?? ""} ${session.amount_total} cents paid, ${amountDue(so)} due. Left unpaid; check it in Stripe.` });
      return;
    }
  }
  const done = await markCardPaid(db, so.id);
  // Cancelled as they were paying: the money goes straight back.
  if (done?.status === "cancelled") await refundLatePayment(db, so.id);
}

/**
 * The Stripe Checkout to pay a card order with: the order's current one while it's still open, in
 * the form the site uses now and with a few minutes left; otherwise a new one, after which the old
 * one is closed so the order can't be paid twice. (The webhook ignores the old one expiring.)
 */
export async function openCardSession(so: typeof salesOrders.$inferSelect, email: string | null, origin: string): Promise<StripeSession> {
  const mode = stripeEmbedded() ? "embedded_page" : "hosted_page";
  const old = so.stripeSessionId ? await getCheckoutSession(so.stripeSessionId).catch(() => null) : null;
  if (old?.status === "open" && old.ui_mode === mode && old.expires_at - Date.now() / 1000 > 5 * 60) return old;
  const locale = await getLocale();
  const session = await createCheckoutSession({ id: so.id, number: so.number, totalCents: amountDue(so), email, locale }, origin);
  const db = await getDb();
  await db.update(salesOrders).set({ stripeSessionId: session.id }).where(eq(salesOrders.id, so.id));
  if (old?.status === "open") await expireCheckoutSession(old.id).catch(() => {});
  return session;
}

/** Time needed to place the order and get through the bank's approval before the Checkout expires. */
const INLINE_MIN_S = 6 * 60;
const tooLate = () => new FieldError("The card form timed out. Enter your card again.", "cardSession");

/** Card fields on the checkout page for this customer and amount. */
export async function openInlineSession(customerId: string, amountCents: number, email: string | null, origin: string) {
  const session = await createInlineSession({ customerId, amountCents, email: email && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email.trim()) ? email.trim() : null }, origin);
  if (!session.client_secret) throw new Error(`Stripe session ${session.id} has no client secret`);
  return { sessionId: session.id, clientSecret: session.client_secret };
}

/**
 * The Checkout behind the card fields, checked before an order is placed with it: this customer's,
 * still open with time left, and not already another order's (`orderId`: this one, on a second try).
 */
export async function inlineSession(id: string, customerId: string, orderId: string | null) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) throw tooLate();
  const s = await getCheckoutSession(id);
  if (s.metadata?.customer_id !== customerId || s.ui_mode !== "elements") throw new UserError("Please reload the page and try again.");
  if ((s.metadata.sales_order_id ?? orderId) !== orderId) throw tooLate();
  // Paid already, with this order: the answer to an earlier try got lost. Nothing to charge again.
  if (s.status === "complete" && orderId) return s;
  if (s.status !== "open" || s.expires_at - Date.now() / 1000 < (orderId ? 30 : INLINE_MIN_S)) throw tooLate();
  return s;
}

/** Ties a placed card order to the Checkout it's about to be charged with. Safe to repeat. */
export async function bindInlineSession(so: typeof salesOrders.$inferSelect, session: StripeSession) {
  if (session.amount_total !== amountDue(so)) throw new UserError("The total has changed. Reload the page and check it.");
  // Ours first: if Stripe isn't told, the Checkout expiring still finds the order (the webhook looks by it too).
  await (await getDb()).update(salesOrders).set({ stripeSessionId: session.id }).where(eq(salesOrders.id, so.id));
  if (session.metadata.sales_order_id !== so.id) await bindSession(session.id, so);
}
