import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Stripe Checkout over the REST API (no SDK needed). Card payments are offered only
// when STRIPE_SECRET_KEY is set; webhooks need STRIPE_WEBHOOK_SECRET.

export const stripeEnabled = () => !!process.env.STRIPE_SECRET_KEY;

/**
 * With the publishable key as well, the card form is shown on our own page (/checkout/pay,
 * Stripe's embedded Checkout) instead of sending the customer off to checkout.stripe.com.
 */
export const stripeEmbedded = () => stripeEnabled() && !!process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

/** Stripe said no, for a reason that won't change by asking again the same way (not a lost connection). */
export class StripeRefused extends Error {}

async function stripe<T>(path: string, params?: Record<string, string>, method: "GET" | "POST" = "POST", idempotencyKey?: string): Promise<T> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: params ? new URLSearchParams(params) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json();
  if (!res.ok) throw new (res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 429 ? StripeRefused : Error)(`Stripe: ${json?.error?.message ?? res.status}`);
  return json as T;
}

export type StripeSession = {
  id: string;
  status: "open" | "complete" | "expired";
  ui_mode: "hosted_page" | "embedded_page" | "elements" | "form";
  /** Hosted page only. */
  url: string | null;
  /** Embedded form only: what the browser mounts it with. */
  client_secret: string | null;
  expires_at: number;
  payment_status: "paid" | "unpaid" | "no_payment_required";
  payment_intent: string | null;
  metadata: Record<string, string>;
  amount_total: number | null;
};

/** One Checkout line for the whole order (the itemised breakdown lives on our invoice), so Stripe charges exactly our total. */
export async function createCheckoutSession(o: { id: string; number: string; totalCents: number; email: string | null; locale?: "en" | "zh" }, origin: string) {
  const params: Record<string, string> = {
    mode: "payment",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "aud",
    "line_items[0][price_data][unit_amount]": String(o.totalCents),
    "line_items[0][price_data][product_data][name]": `Foodpac order ${o.number} (incl. GST)`,
    client_reference_id: o.id,
    "metadata[sales_order_id]": o.id,
    "payment_intent_data[metadata][sales_order_id]": o.id,
    ...(stripeEmbedded()
      ? {
          ui_mode: "embedded_page",
          // Cards finish on our page (the form calls onComplete); only payment methods that have
          // to leave for their bank come back through return_url.
          redirect_on_completion: "if_required",
          return_url: `${origin}/checkout/done?order=${o.id}&session_id={CHECKOUT_SESSION_ID}`,
        }
      : {
          success_url: `${origin}/checkout/done?order=${o.id}&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/checkout/done?order=${o.id}&cancelled=1`,
        }),
    // Unpaid sessions expire after 30 minutes and the reserved stock is released (webhook).
    expires_at: String(Math.floor(Date.now() / 1000) + 31 * 60),
  };
  if (o.email) params.customer_email = o.email;
  // The card form in the language the customer reads the site in.
  if (o.locale) params.locale = o.locale;
  return stripe<StripeSession>("checkout/sessions", params);
}

/**
 * A Checkout to pay on our own checkout page (Stripe's fields there). Made before there is an order (the
 * fields need it), so it isn't for one yet: bindSession says which, just before the card is charged.
 */
export async function createInlineSession(o: { customerId: string; amountCents: number; email: string | null }, origin: string) {
  return stripe<StripeSession>("checkout/sessions", {
    mode: "payment",
    ui_mode: "elements",
    // No list of ways to pay: whatever is switched on in Stripe (Settings → Payment methods) is offered.
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "aud",
    "line_items[0][price_data][unit_amount]": String(o.amountCents),
    "line_items[0][price_data][product_data][name]": "Foodpac order (incl. GST)",
    "metadata[customer_id]": o.customerId,
    // Only for a bank that has to take the customer away to approve it.
    return_url: `${origin}/checkout/done?session_id={CHECKOUT_SESSION_ID}`,
    // An order left unpaid is released when this expires (webhook).
    expires_at: String(Math.floor(Date.now() / 1000) + 60 * 60),
    ...(o.email ? { customer_email: o.email } : {}),
  });
}

/** Says which order a Checkout made ahead of it is for. */
export const bindSession = (id: string, so: { id: string; number: string }) =>
  stripe<StripeSession>(`checkout/sessions/${encodeURIComponent(id)}`, {
    "metadata[sales_order_id]": so.id,
    "payment_intent_data[metadata][sales_order_id]": so.id,
    "payment_intent_data[description]": `Foodpac order ${so.number}`,
  });

export const getCheckoutSession = (id: string) => stripe<StripeSession>(`checkout/sessions/${encodeURIComponent(id)}`, undefined, "GET");

export const expireCheckoutSession = (id: string) => stripe<StripeSession>(`checkout/sessions/${encodeURIComponent(id)}/expire`);

export type StripeRefund = { id: string; status: "pending" | "requires_action" | "succeeded" | "failed" | "canceled"; amount: number; metadata: Record<string, string> };

/** Refunds `amountCents` of a payment to how it was paid. `refundId` is our own id for it; the key makes asking twice the same refund. */
export const refundPayment = (paymentIntent: string, amountCents: number, refundId: string, key: string) =>
  stripe<StripeRefund>("refunds", { payment_intent: paymentIntent, amount: String(amountCents), "metadata[order_refund_id]": refundId }, "POST", key);

/** Every refund there has been of a payment. */
export const listRefunds = async (paymentIntent: string) =>
  (await stripe<{ data: StripeRefund[] }>(`refunds?payment_intent=${encodeURIComponent(paymentIntent)}&limit=100`, undefined, "GET")).data;

/** Verifies the Stripe-Signature header (HMAC-SHA256 of "timestamp.body", 5-minute tolerance). */
export function verifyWebhook(body: string, header: string | null) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return null;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return null;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const ok = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .some((p) => {
      const got = Buffer.from(p.slice(3), "hex");
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
  return ok ? (JSON.parse(body) as { type: string; data: { object: StripeSession } }) : null;
}
