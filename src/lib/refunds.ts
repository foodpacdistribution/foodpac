import "server-only";
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { siteInfo } from "@/app/(site)/site-info";
import { postCredit } from "./credit";
import { type DB, getDb } from "./db";
import { customerReturns, orderRefunds, salesOrders } from "./db/schema";
import { esc, layout, officeEmail, rows, sendEmail } from "./email";
import { amountDue, aud } from "./money";
import { customerEmail, shopTag } from "./notify";
import { getSettings, UserError } from "./planning";
import { takeOffOnline } from "./sale-payments";
import { cancelOrder } from "./shop";
import { emailSiteUrl } from "./site-url";
import { expireCheckoutSession, getCheckoutSession, listRefunds, notRealMoney, refundPayment, StripeRefused, type StripeSession, stripeEnabled } from "./stripe";

// Money back to how the customer paid (card, Apple Pay, Alipay… whatever Stripe took it by). The
// refund is written down with the cancellation or return it's for, then sent to Stripe: at once, and
// again by the office if Stripe couldn't take it. Never twice: each has its own key, and Stripe's own
// list is looked at first.

type Order = typeof salesOrders.$inferSelect;

/** What an order took through Stripe, and what of it can still go back. Null when it wasn't paid that way. */
export async function refundable(so: Pick<Order, "paymentMethod" | "stripeSessionId">) {
  if (so.paymentMethod !== "card" || !so.stripeSessionId || !stripeEnabled() || nothingCharged(so)) return null;
  return left(await getCheckoutSession(so.stripeSessionId));
}

/** Paid with test keys, before the live ones went in: no money to give back, and Stripe's live side doesn't know it. */
const nothingCharged = (so: { stripeSessionId: string | null }) => notRealMoney({ id: so.stripeSessionId ?? "", livemode: true });

async function left(session: StripeSession) {
  if (session.payment_status !== "paid" || !session.payment_intent) return null;
  const gone = (await listRefunds(session.payment_intent)).filter((r) => r.status !== "failed" && r.status !== "canceled").reduce((t, r) => t + r.amount, 0);
  return { paymentIntent: session.payment_intent, chargedCents: session.amount_total ?? 0, leftCents: Math.max(0, (session.amount_total ?? 0) - gone) };
}

/**
 * Cancels an order and gives the money back: to how they paid, or (`to` "credit") as store credit,
 * which they can spend at once. A card payment still open is closed first, so it can't be paid after.
 * If Stripe can't be asked what was paid, nothing is cancelled. Returns what went back and where.
 */
export async function cancelAndRefund(db: DB, so: Order, opts: { to: "original" | "credit"; by: string | null }) {
  let paid: Awaited<ReturnType<typeof refundable>> = null;
  if (so.paymentMethod === "card" && so.stripeSessionId && stripeEnabled() && !nothingCharged(so)) {
    let session = await getCheckoutSession(so.stripeSessionId).catch((e: unknown) => {
      console.error(e);
      throw new UserError("We couldn't check the payment just now, so nothing was cancelled. Please try again in a minute.");
    });
    if (session.status === "open") {
      // Paid this very moment: it won't close, and is then refunded like any other.
      await expireCheckoutSession(session.id).catch(() => {});
      session = await getCheckoutSession(session.id);
      if (session.status === "open") throw new UserError("We couldn't check the payment just now, so nothing was cancelled. Please try again in a minute.");
    }
    paid = await left(session);
  }
  // One card payment for an order split into a back order: each gives back only its own share (also
  // when the other one was cancelled: what was paid for it may have gone to store credit).
  const shared =
    paid && so.stripeSessionId
      ? (await db.select({ id: salesOrders.id }).from(salesOrders).where(and(eq(salesOrders.stripeSessionId, so.stripeSessionId), ne(salesOrders.id, so.id))).limit(1)).length > 0
      : false;
  let cents = 0;
  const refund = await db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [now] = await tx.select().from(salesOrders).where(eq(salesOrders.id, so.id)).for("update");
    if (!now || now.status === "cancelled") return null;
    // Changed since it was paid: only what's still on it goes back (the rest is store credit already).
    const online = now.paymentMethod === "card" ? await takeOffOnline(tx, now, opts.by) : null;
    cents = Math.min(paid?.leftCents ?? 0, online ?? (shared ? amountDue(now) : Infinity));
    await cancelOrder(tx, so.id);
    if (cents <= 0) return null;
    if (opts.to === "credit") {
      await postCredit(tx, { customerId: so.customerId, type: "return_credit", amount: cents / 100, sourceType: "sales_order", sourceId: so.id, sourceNumber: so.number, description: "Order cancelled", by: opts.by });
      await tx.update(salesOrders).set({ paymentStatus: "refunded" }).where(eq(salesOrders.id, so.id));
      return null;
    }
    const [row] = await tx.insert(orderRefunds).values({ salesOrderId: so.id, amountCents: cents, createdBy: opts.by }).onConflictDoNothing().returning({ id: orderRefunds.id });
    return row ?? null;
  });
  const sent = refund ? await sendRefund(db, refund.id) : null;
  return { cents, to: cents > 0 ? opts.to : null, sent: sent?.ok ?? null };
}

/**
 * A payment that came through for an order already cancelled (they paid as it timed out): it goes
 * straight back. Safe to call more than once.
 */
export async function refundLatePayment(db: DB, salesOrderId: string) {
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so || so.status !== "cancelled" || so.paymentStatus === "refunded") return;
  const paid = await refundable(so);
  if (!paid?.leftCents) return;
  const [row] = await db.insert(orderRefunds).values({ salesOrderId, amountCents: paid.leftCents }).onConflictDoNothing().returning({ id: orderRefunds.id });
  if (row) await sendRefund(db, row.id);
}

/** Sends a refund that's written down. `again`: the office trying one that failed. Never throws: a failure stays on the refund, and the office hears. */
export async function sendRefund(db: DB, id: string, again = false): Promise<{ ok: true } | { ok: false; error: string }> {
  const [r] = await db.select({ refund: orderRefunds, so: salesOrders }).from(orderRefunds).innerJoin(salesOrders, eq(salesOrders.id, orderRefunds.salesOrderId)).where(eq(orderRefunds.id, id)).limit(1);
  if (!r) return { ok: false, error: "Refund not found." };
  if (r.refund.status === "sent") return { ok: true };
  const { refund, so } = r;
  try {
    if (!so.stripeSessionId || !stripeEnabled()) throw new StripeRefused("This order wasn't paid through Stripe.");
    const session = await getCheckoutSession(so.stripeSessionId);
    if (!session.payment_intent) throw new StripeRefused("Stripe has no payment for this order to refund.");
    // Sent before, and the answer lost? Then that's the one.
    const had = (await listRefunds(session.payment_intent)).find((x) => x.metadata?.order_refund_id === id && x.status !== "failed" && x.status !== "canceled");
    const done = had ?? (await refundPayment(session.payment_intent, refund.amountCents, id, `order-refund-${id}-${refund.attempt}`));
    if (done.status === "failed" || done.status === "canceled") throw new StripeRefused(`Stripe: the refund ${done.status}.`);
    const [first] = await db
      .update(orderRefunds)
      .set({ status: "sent", providerId: done.id, error: null, sentAt: new Date() })
      .where(and(eq(orderRefunds.id, id), inArray(orderRefunds.status, ["pending", "failed"])))
      .returning({ id: orderRefunds.id });
    if (refund.customerReturnId) await db.update(customerReturns).set({ refundReference: `Stripe ${done.id}` }).where(eq(customerReturns.id, refund.customerReturnId));
    else await db.update(salesOrders).set({ paymentStatus: "refunded" }).where(eq(salesOrders.id, so.id));
    if (first) await refundSentEmail(so, refund.amountCents);
    return { ok: true };
  } catch (err) {
    const refused = err instanceof StripeRefused;
    const error = refused ? (err as Error).message.replace(/^Stripe: /, "") : "Stripe couldn't be reached, so it isn't known yet whether the refund went. It's safe to try again.";
    console.error(`[refund] ${so.number}:`, err);
    await db
      .update(orderRefunds)
      .set({ status: "failed", error, ...(refused ? { attempt: sql`${orderRefunds.attempt} + 1` } : {}) })
      .where(and(eq(orderRefunds.id, id), inArray(orderRefunds.status, ["pending", "failed"])));
    if (!again) await refundFailedEmail(so, refund.amountCents, error);
    return { ok: false, error };
  }
}

/** Refunds written down but never sent (the server was cut off just then): sent now. Ones Stripe refused wait for the office. */
export async function sendWaitingRefunds(db: DB, now = new Date()) {
  const waiting = await db
    .select({ id: orderRefunds.id })
    .from(orderRefunds)
    .where(and(eq(orderRefunds.status, "pending"), lt(orderRefunds.createdAt, new Date(now.getTime() - 10 * 60_000))));
  let sent = 0;
  for (const r of waiting) if ((await sendRefund(db, r.id)).ok) sent++;
  return { waiting: waiting.length, sent };
}

/** The customer's note that their money is on its way, and when to look for it. */
async function refundSentEmail(so: Order, cents: number) {
  const db = await getDb();
  const to = await customerEmail(db, so.customerId);
  if (!to) return;
  const url = `${emailSiteUrl()}/portal/orders/${so.id}`;
  const lead = `We've sent ${aud(cents)} back to the way you paid for order ${so.number}. Banks usually take 5 to 10 business days to show it. 我们已将 ${aud(cents)} 原路退回，银行通常需要 5–10 个工作日到账。`;
  await sendEmail({
    to,
    subject: `Refund ${aud(cents)} · order ${so.number}${await shopTag(db, so.customerId)}`,
    html: layout({ site: siteInfo(await getSettings(db)), preview: lead, heading: "Your refund is on its way", body: `<p style="margin:0">${esc(lead)}</p>${rows([["Order", `<strong>${esc(so.number)}</strong>`], ["Refunded", esc(aud(cents))]])}`, button: { label: "View the order", url } }),
    text: `${lead}\n\n${url}`,
  });
}

async function refundFailedEmail(so: Order, cents: number, error: string) {
  const to = officeEmail();
  if (!to) return;
  const url = `${emailSiteUrl()}/admin/sales/${so.id}#payment`;
  const lead = `The ${aud(cents)} refund for order ${so.number} didn't go through: ${error} The customer hasn't been paid back yet. Open the order to send it again.`;
  await sendEmail({
    to,
    subject: `Refund didn't go through: ${so.number} · ${aud(cents)}`,
    html: layout({ preview: lead, heading: "A refund needs sending again", body: `<p style="margin:0">${esc(lead)}</p>`, button: { label: "Open the order", url } }),
    text: `${lead}\n\n${url}`,
  });
}
