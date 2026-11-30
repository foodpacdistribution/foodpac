import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { getLocale } from "./i18n/server";
import { salesOrders } from "./db/schema";
import { markCardPaid } from "./shop";
import { createCheckoutSession, expireCheckoutSession, getCheckoutSession, refundPayment, stripeEmbedded, stripeEnabled, type StripeSession } from "./stripe";
import { amountDue } from "./money";

/** Return from Stripe: confirm straight away if the payment went through (the webhook may lag or not be set up). */
export async function confirmCardReturn(salesOrderId: string, sessionId: string) {
  const db = await getDb();
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so || so.stripeSessionId !== sessionId || so.paymentStatus === "paid" || !stripeEnabled()) return;
  const session = await getCheckoutSession(sessionId);
  if (session.payment_status === "paid" && session.metadata?.sales_order_id === so.id) await markCardPaid(db, so.id);
}

/** Before cancelling a card order: refund it if paid, or close the open checkout so it can't be paid later. */
export async function refundOrExpire(so: typeof salesOrders.$inferSelect) {
  if (so.paymentMethod !== "card" || !so.stripeSessionId || !stripeEnabled()) return;
  const db = await getDb();
  const session = await getCheckoutSession(so.stripeSessionId);
  if (session.payment_status === "paid" && session.payment_intent) {
    await refundPayment(session.payment_intent);
    await db.update(salesOrders).set({ paymentStatus: "refunded" }).where(eq(salesOrders.id, so.id));
  } else {
    await expireCheckoutSession(so.stripeSessionId).catch(() => {});
  }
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
