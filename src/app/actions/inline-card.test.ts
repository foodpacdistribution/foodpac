import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "@/lib/db";
import { cartItems, customers, products, salesOrders, settings, users } from "@/lib/db/schema";

// Paying by card on the checkout page: Stripe's Checkout is made before the order, then tied to it.

const state = { db: null as unknown as DB, customer: null as unknown as typeof customers.$inferSelect, user: null as unknown as { id: string; email: string; shops: { id: string }[] } };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => state.db }));
vi.mock("@/lib/auth/dal", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/dal")>()), assertCustomer: async () => ({ user: state.user, customer: state.customer }) }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
const refreshed = vi.hoisted(() => ({ n: 0 }));
vi.mock("next/cache", () => ({ revalidatePath: () => void refreshed.n++ }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "shop.test", "x-forwarded-proto": "https" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_x");
vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_x");

const { checkout, startCardPayment } = await import("./shop");
const { confirmCardReturn } = await import("@/lib/payments");
const { POST: webhook } = await import("@/app/api/stripe/webhook/route");

/** Stripe, as far as Checkouts go. */
type S = { id: string; status: string; ui_mode: string; payment_status: string; amount_total: number; expires_at: number; metadata: Record<string, string>; payment_intent: string | null; client_secret: string; url: null };
const sessions = new Map<string, S>();
let calls: string[] = [];
let n = 0;
vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: URLSearchParams }) => {
  const path = url.replace("https://api.stripe.com/v1/", "");
  const b = init.body ?? new URLSearchParams();
  calls.push(`${init.method} ${path.replace(/cs_\d+/, "cs")}`);
  const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (path === "checkout/sessions") {
    const s: S = { id: `cs_${++n}`, status: "open", ui_mode: b.get("ui_mode") ?? "hosted_page", payment_status: "unpaid", amount_total: Number(b.get("line_items[0][price_data][unit_amount]")), expires_at: Number(b.get("expires_at")), metadata: {}, payment_intent: null, client_secret: "secret", url: null };
    for (const [k, v] of b) if (k.startsWith("metadata[")) s.metadata[k.slice(9, -1)] = v;
    sessions.set(s.id, s);
    return json(s);
  }
  const s = sessions.get(path.split("/")[2])!;
  if (path.endsWith("/expire")) s.status = "expired";
  for (const [k, v] of b) if (k.startsWith("metadata[")) s.metadata[k.slice(9, -1)] = v;
  return json(s);
});

const formOf = (over: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ idempotencyKey: "key-1", shop: state.customer.id, method: "card", recipient: "Amy", address: "1 Test St", ...over })) f.set(k, v);
  return f;
};
const start = async () => {
  const r = await startCardPayment(false);
  if (!r.ok || !r.data) throw new Error(JSON.stringify(r));
  return r.data;
};
const send = (type: string, s: S) => {
  const body = JSON.stringify({ type, data: { object: s } });
  const t = Math.floor(Date.now() / 1000);
  return webhook(new Request("https://shop.test/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${createHmac("sha256", "whsec_x").update(`${t}.${body}`).digest("hex")}` } }));
};
const order = async () => (await state.db.select().from(salesOrders))[0];
const stock = async () => (await state.db.select().from(products))[0].stock;
let product: string;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
  await state.db.insert(settings).values({ id: 1, deliveryFeeCents: 0 }).onConflictDoNothing();
}, 30000);

beforeEach(async () => {
  for (const t of [salesOrders, cartItems, users, products, customers]) await state.db.delete(t);
  sessions.clear();
  calls = [];
  refreshed.n = 0;
  [state.customer] = await state.db.insert(customers).values({ name: "Noodle Boss", email: "boss@x.test" }).returning();
  const [u] = await state.db.insert(users).values({ email: "boss@x.test", name: "Amy", role: "customer", customerId: state.customer.id, passwordHash: "x" }).returning();
  state.user = { id: u.id, email: u.email, shops: [{ id: state.customer.id }] };
  [{ id: product }] = await state.db.insert(products).values({ sku: "CUP", name: "Cups", category: "Cups & lids", unit: "carton", priceCents: 1000, stock: 10 }).returning({ id: products.id });
  await state.db.insert(cartItems).values({ customerId: state.customer.id, productId: product, qty: 2 });
});

describe("card fields on the checkout page", () => {
  it("open for what the cart comes to, without an order or holding stock", async () => {
    const s = await start();
    expect(s.amountCents).toBe(sessions.get(s.sessionId)!.amount_total);
    expect(sessions.get(s.sessionId)).toMatchObject({ ui_mode: "elements", metadata: { customer_id: state.customer.id } });
    expect(await order()).toBeUndefined();
    expect(await stock()).toBe(10);
  });

  it("place the order when Pay is pressed, tie it to the payment, and stay on the page", async () => {
    const s = await start();
    const r = await checkout(undefined, formOf({ cardSession: s.sessionId }));
    const so = await order();
    expect(r).toMatchObject({ ok: true, data: { orderId: so.id, number: so.number } });
    expect(so).toMatchObject({ status: "pending", paymentStatus: "unpaid", stripeSessionId: s.sessionId, totalCents: s.amountCents });
    expect(sessions.get(s.sessionId)!.metadata.sales_order_id).toBe(so.id);
    expect(await stock()).toBe(8);
    // A refresh would send the page, with its card fields, to the now empty cart.
    expect(refreshed.n).toBe(0);
    Object.assign(sessions.get(s.sessionId)!, { status: "complete", payment_status: "paid" });
    await confirmCardReturn(so.id, s.sessionId);
    expect(await order()).toMatchObject({ status: "confirmed", paymentStatus: "paid" });
  });

  it("use the same order and payment when the first card is declined", async () => {
    const s = await start();
    await checkout(undefined, formOf({ cardSession: s.sessionId, saveAddress: "on" }));
    const again = await checkout(undefined, formOf({ cardSession: s.sessionId, saveAddress: "on" }));
    expect(again).toMatchObject({ ok: true, data: { orderId: (await order()).id } });
    expect(await state.db.select().from(salesOrders)).toHaveLength(1);
    expect(await state.db.select().from(schema.customerAddresses)).toHaveLength(1);
    expect(await stock()).toBe(8);
  });

  it("don't charge again when the answer to a payment was lost", async () => {
    const s = await start();
    await checkout(undefined, formOf({ cardSession: s.sessionId }));
    Object.assign(sessions.get(s.sessionId)!, { status: "complete", payment_status: "paid" });
    expect(await checkout(undefined, formOf({ cardSession: s.sessionId }))).toMatchObject({ ok: true, data: { paid: true } });
  });

  it("place nothing when the total has changed since", async () => {
    const s = await start();
    await state.db.update(cartItems).set({ qty: 5 });
    expect(await checkout(undefined, formOf({ cardSession: s.sessionId }))).toMatchObject({ ok: false, error: expect.stringContaining("total has changed") });
    expect(await order()).toBeUndefined();
    expect(await stock()).toBe(10);
  });

  it("place nothing with someone else's, a closed, an expiring or a made-up payment", async () => {
    const s = await start();
    const real = sessions.get(s.sessionId)!;
    const refused = async (over: Partial<S>, id = s.sessionId) => {
      sessions.set(s.sessionId, { ...real, ...over });
      const r = await checkout(undefined, formOf({ cardSession: id }));
      expect(r.ok, JSON.stringify(over)).toBe(false);
      expect(await order()).toBeUndefined();
      return r;
    };
    await refused({ metadata: { customer_id: "someone-else" } });
    await refused({ ui_mode: "embedded_page" });
    expect(await refused({ status: "expired" })).toMatchObject({ field: "cardSession" });
    expect(await refused({ expires_at: Math.floor(Date.now() / 1000) + 60 })).toMatchObject({ field: "cardSession" });
    await refused({ metadata: { ...real.metadata, sales_order_id: "another-order" } });
    await refused({ status: "complete" });
    await refused({}, "../refunds");
  });

  it("aren't offered with an empty cart", async () => {
    await state.db.delete(cartItems);
    expect(await startCardPayment(false)).toMatchObject({ ok: false });
  });
});

describe("Stripe's messages about them", () => {
  it("an unpaid order is released when its payment expires, even if Stripe wasn't told the order", async () => {
    const s = await start();
    await checkout(undefined, formOf({ cardSession: s.sessionId }));
    const real = sessions.get(s.sessionId)!;
    await send("checkout.session.expired", { ...real, status: "expired", metadata: { customer_id: state.customer.id } });
    expect(await order()).toMatchObject({ status: "cancelled", paymentStatus: "failed" });
    expect(await stock()).toBe(10);
  });

  it("a payment marks the order paid, and one for no order is left alone", async () => {
    const s = await start();
    expect(await (await send("checkout.session.expired", sessions.get(s.sessionId)!)).json()).toEqual({ ignored: true });
    await checkout(undefined, formOf({ cardSession: s.sessionId }));
    await send("checkout.session.completed", { ...sessions.get(s.sessionId)!, payment_status: "paid" });
    expect(await order()).toMatchObject({ status: "confirmed", paymentStatus: "paid" });
  });
});

it("without card fields, a card order still goes to the payment page", async () => {
  await expect(checkout(undefined, formOf())).rejects.toThrow(/^to \/checkout\/pay\?order=/);
  expect((await state.db.select().from(salesOrders).where(eq(salesOrders.customerId, state.customer.id)))[0].status).toBe("pending");
  expect(calls).toContain("POST checkout/sessions");
});
