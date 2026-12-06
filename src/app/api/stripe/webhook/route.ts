import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { salesOrders } from "@/lib/db/schema";
import { settlePayment } from "@/lib/payments";
import { cancelOrder } from "@/lib/shop";
import { notRealMoney, verifyWebhook } from "@/lib/stripe";

/** Stripe calls this for Checkout events. Only signed events are trusted. */
export async function POST(req: Request) {
  const event = verifyWebhook(await req.text(), req.headers.get("stripe-signature"));
  if (!event) return new Response("Invalid signature", { status: 400 });

  const session = event.data.object;
  // Test events say nothing about real orders (a test Checkout expiring mustn't cancel one).
  if (notRealMoney(session)) return Response.json({ ignored: true });
  const db = await getDb();
  // Card fields on the checkout page open a Checkout before there's an order, so it may only be known by its id.
  const orderId =
    session.metadata?.sales_order_id ??
    (await db.select({ id: salesOrders.id }).from(salesOrders).where(and(eq(salesOrders.stripeSessionId, session.id), isNull(salesOrders.backOrderOf))).limit(1))[0]?.id;
  if (!orderId) return Response.json({ ignored: true });

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    await settlePayment(db, orderId, session);
  } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, orderId)).limit(1);
    // Only release the stock if the order never got paid (and is still waiting for it), and only
    // for its current checkout: an older one closed when the customer started paying again doesn't count.
    if (so && so.status === "pending" && so.paymentStatus === "unpaid" && so.stripeSessionId === session.id) {
      await cancelOrder(db, orderId);
      await db.update(salesOrders).set({ paymentStatus: "failed" }).where(eq(salesOrders.id, orderId));
    }
  }
  return Response.json({ received: true });
}
