import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customerCreditTransactions, customerReturnItems, customerReturns, customers, orderRefunds, orders, products, salesOrderItems, salesOrders, settings, users } from "./db/schema";
import { shiftDate } from "./dates";
import { todayIn } from "./time";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ db: null as unknown, mail: [] as string[] }));
vi.mock("./db", async (orig) => ({ ...(await orig<typeof import("./db")>()), getDb: async () => state.db }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("./email", async (orig) => ({ ...(await orig<typeof import("./email")>()), officeEmail: () => "office@x.test", sendEmail: async (m: { subject: string }) => (state.mail.push(m.subject), true) }));
vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");

const { cancelAndRefund, refundLatePayment, sendRefund, sendWaitingRefunds } = await import("./refunds");
const { completeCustomerReturn, receiveCustomerReturn, receivedValue, returnFacts } = await import("./customer-returns");
const { answerReturnRequest, askForReturn, returnOptions } = await import("./return-requests");
const { creditBalance } = await import("./credit");
const { markCardPaid } = await import("./shop");
const { updateStaffOrder } = await import("./staff-orders");
const { paymentsFor, recordPayment, voidPayment } = await import("./sale-payments");
const { settlePayment } = await import("./payments");
const { splitBackOrder, declineBackOrder } = await import("./back-orders");
const { orderHistory } = await import("./order-history");

/** Stripe: one payment and what has gone back of it. */
let session: { id: string; status: string; payment_status: string; payment_intent: string | null; amount_total: number; metadata: Record<string, string> };
let refunds: { id: string; status: string; amount: number; metadata: Record<string, string> }[];
let byKey: Map<string, unknown>;
/** What the next refund request meets: refused, no answer after it went, or no answer before. */
let trouble: null | "refused" | "lost" | "down";
let asked: string[];
vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: URLSearchParams; headers: Record<string, string> }) => {
  const path = url.replace("https://api.stripe.com/v1/", "");
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  if (path.startsWith("checkout/sessions/")) {
    if (trouble === "down") throw new Error("network");
    if (path.endsWith("/expire") && session.status === "open") session.status = "expired";
    return json(session);
  }
  if (init.method === "GET") return json({ data: refunds });
  const key = init.headers["Idempotency-Key"];
  asked.push(key);
  if (byKey.has(key)) return json(byKey.get(key));
  if (trouble === "refused") return json({ error: { message: "The card has been closed." } }, 400);
  const amount = Number(init.body!.get("amount"));
  const gone = refunds.reduce((t, r) => t + r.amount, 0);
  if (gone + amount > session.amount_total) return json({ error: { message: "More than was charged." } }, 400);
  const r = { id: `re_${refunds.length + 1}`, status: "succeeded", amount, metadata: { order_refund_id: init.body!.get("metadata[order_refund_id]")! } };
  refunds.push(r);
  byKey.set(key, r);
  if (trouble === "lost") throw new Error("socket hang up");
  return json(r);
});

let db: DB;
let shop: string;
let user: string;
let cup: string;
let dim: string;
let so: typeof salesOrders.$inferSelect;
const today = todayIn("Australia/Brisbane");
// A fresh database each time: store credit history can't be deleted.
beforeEach(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  state.db = db;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  state.mail = [];
  refunds = [];
  byKey = new Map();
  trouble = null;
  asked = [];
  [{ id: shop }] = await db.insert(customers).values({ name: "Noodle Boss", email: "boss@x.test" }).returning();
  [{ id: user }] = await db.insert(users).values({ email: "boss@x.test", name: "Amy", role: "customer", customerId: shop, passwordHash: "x" }).returning();
  [{ id: cup }, { id: dim }] = await db
    .insert(products)
    .values([{ sku: "CUP", name: "Cups", category: "Cups & lids", unit: "carton", priceCents: 1000, stock: 8 }, { sku: "DIM", name: "Dim sims", category: "Frozen food", unit: "carton", priceCents: 1000, stock: 9 }])
    .returning();
  // $30 ex GST, $33 in all, paid online.
  [so] = await db
    .insert(salesOrders)
    .values({ number: "FP-1", customerId: shop, userId: user, status: "confirmed", paymentStatus: "paid", paymentMethod: "card", subtotalCents: 3000, deliveryFeeCents: 0, gstCents: 300, totalCents: 3300, deliveryDate: today, recipient: "Amy", address: "1 St", idempotencyKey: "k1", stripeSessionId: "cs_1" })
    .returning();
  await db.insert(salesOrderItems).values([
    { salesOrderId: so.id, productId: cup, sku: "CUP", name: "Cups", packSize: "", unit: "carton", unitPriceCents: 1000, qty: 2, gst: true, lineCents: 2000 },
    { salesOrderId: so.id, productId: dim, sku: "DIM", name: "Dim sims", packSize: "", unit: "carton", unitPriceCents: 1000, qty: 1, gst: true, lineCents: 1000 },
  ]);
  session = { id: "cs_1", status: "complete", payment_status: "paid", payment_intent: "pi_1", amount_total: 3300, metadata: { sales_order_id: so.id } };
}, 30000);
const order = async () => (await db.select().from(salesOrders).where(eq(salesOrders.id, so.id)))[0];
const rows = () => db.select().from(orderRefunds);
const cancel = (to: "original" | "credit" = "original") => cancelAndRefund(db, so, { to, by: user });

describe("changing an order paid online", () => {
  /** The order as `cups` cups (and the one dim sims), at $11 each with GST. */
  const change = (cups: number) =>
    updateStaffOrder(
      db,
      so.id,
      { deliveryDate: today, recipient: "Amy", phone: null, address: "1 St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0, lines: [{ productId: cup, qty: cups, unitPriceCents: 1000 }, { productId: dim, qty: 1, unitPriceCents: 1000 }] },
      today,
      user,
    );
  const bank = { method: "bank_transfer" as const, paidOn: today };

  it("owes the difference when it costs more, and is paid once that's in", async () => {
    await change(4);
    expect(await order()).toMatchObject({ totalCents: 5500, paidCents: 3300, paymentStatus: "unpaid", status: "confirmed" });
    expect((await paymentsFor(db, so.id)).map((p) => [p.amountCents, p.method, p.reference])).toEqual([[3300, "card", "Stripe cs_1"]]);
    expect((await db.select().from(products).where(eq(products.id, cup)))[0].stock).toBe(6);
    // Stripe telling us about the same payment again doesn't pay the difference.
    await settlePayment(db, so.id, session as never);
    expect(await order()).toMatchObject({ paymentStatus: "unpaid" });
    await expect(voidPayment(db, (await paymentsFor(db, so.id))[0].id, user)).rejects.toThrow(/paid online/);
    expect(await recordPayment(db, so.id, bank, today, user)).toMatchObject({ paymentStatus: "paid", paidCents: 5500 });
  });

  it("gives the difference as store credit when it costs less, and refunds only the rest if cancelled", async () => {
    expect(await change(1)).toMatchObject({ creditedCents: 1100 });
    expect(await order()).toMatchObject({ totalCents: 2200, paidCents: 2200, paymentStatus: "paid" });
    expect(await creditBalance(db, shop)).toBe(11);
    expect(await cancel()).toMatchObject({ cents: 2200, sent: true });
    expect(await order()).toMatchObject({ status: "cancelled", paymentStatus: "refunded", paidCents: 0 });
    expect(refunds.map((r) => r.amount)).toEqual([2200]);
    expect(await creditBalance(db, shop)).toBe(11);
  });

  it("changes no money when the total stays the same, and shows the payment once in its history", async () => {
    await change(2);
    expect(await order()).toMatchObject({ totalCents: 3300, paidCents: 0, paymentStatus: "paid" });
    expect(await paymentsFor(db, so.id)).toEqual([]);
    await change(1);
    const titles = (await orderHistory(db, await order())).filter((h) => h.kind === "money").map((h) => h.title);
    expect(titles).toEqual(["Payment received {amount}"]);
  });

  it("isn't cancelled while other money received for it is still here", async () => {
    await change(4);
    await recordPayment(db, so.id, bank, today, user);
    await expect(cancel()).rejects.toThrow(/\$22\.00 has been received/);
    // Nothing changed: the online payment still counts, and nothing went back.
    expect(await order()).toMatchObject({ status: "confirmed", paidCents: 5500 });
    expect(refunds).toEqual([]);
  });

  it("won't pay back twice what came back on a return", async () => {
    await db.insert(customerReturns).values({ returnNumber: "CR-1", salesOrderId: so.id, customerId: shop, reason: "damaged", resolution: "credit", subtotal: 10, gst: 1, total: 11, createdBy: user });
    await expect(change(1)).rejects.toThrow(/customer return \(CR-1\)/);
    expect(await order()).toMatchObject({ totalCents: 3300, paidCents: 0 });
    expect(await creditBalance(db, shop)).toBe(0);
  });

  it("waits until a card order has been paid", async () => {
    await db.update(salesOrders).set({ status: "pending", paymentStatus: "unpaid" }).where(eq(salesOrders.id, so.id));
    await expect(change(1)).rejects.toThrow(/hasn't been paid/);
  });

  it("split off goods turned into store credit aren't refunded again with the rest", async () => {
    const [cups] = await db.select().from(salesOrderItems).where(eq(salesOrderItems.productId, cup));
    const back = await splitBackOrder(db, so.id, user, [{ itemId: cups.id, qty: 1 }]);
    await declineBackOrder(db, back.id, user);
    expect(await creditBalance(db, shop)).toBe(11);
    expect(await cancel()).toMatchObject({ cents: 2200 });
  });
});

describe("cancelling an order paid online", () => {
  it("sends it all back to how they paid, once, and tells them", async () => {
    expect(await cancel()).toEqual({ cents: 3300, to: "original", sent: true });
    expect(await order()).toMatchObject({ status: "cancelled", paymentStatus: "refunded" });
    expect((await rows())[0]).toMatchObject({ status: "sent", amountCents: 3300, providerId: "re_1" });
    expect(state.mail).toEqual(["Refund $33.00 · order FP-1"]);
    expect((await db.select().from(products).where(eq(products.id, cup)))[0].stock).toBe(10);
    await cancel();
    expect(refunds).toHaveLength(1);
  });

  it("or puts it on their store credit at once", async () => {
    expect(await cancel("credit")).toMatchObject({ to: "credit", cents: 3300 });
    expect(await creditBalance(db, shop)).toBe(33);
    expect(await order()).toMatchObject({ status: "cancelled", paymentStatus: "refunded" });
    expect(refunds).toEqual([]);
    // Even if Stripe's message about the payment comes in late.
    await refundLatePayment(db, so.id);
    expect(refunds).toEqual([]);
  });

  it("gives back only what's left when some went back already", async () => {
    refunds.push({ id: "re_0", status: "succeeded", amount: 1300, metadata: {} }, { id: "re_x", status: "failed", amount: 500, metadata: {} });
    expect(await cancel()).toMatchObject({ cents: 2000 });
  });

  it("changes nothing when Stripe can't say what was paid", async () => {
    trouble = "down";
    await expect(cancel()).rejects.toThrow(/nothing was cancelled/);
    expect(await order()).toMatchObject({ status: "confirmed", paymentStatus: "paid" });
  });

  it("keeps a refund Stripe refused, tells the office, and sends it again as a new request", async () => {
    trouble = "refused";
    expect(await cancel()).toMatchObject({ sent: false });
    const [r] = await rows();
    expect(r).toMatchObject({ status: "failed", error: "The card has been closed.", attempt: 2 });
    expect(await order()).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
    expect(state.mail).toEqual(["Refund didn't go through: FP-1 · $33.00"]);
    trouble = null;
    expect(await sendRefund(db, r.id, true)).toEqual({ ok: true });
    expect(new Set(asked).size).toBe(2);
    expect(await order()).toMatchObject({ paymentStatus: "refunded" });
  });

  it("never refunds twice when the answer was lost", async () => {
    trouble = "lost";
    expect(await cancel()).toMatchObject({ sent: false });
    trouble = null;
    const [r] = await rows();
    expect(r.attempt).toBe(1);
    for (let i = 0; i < 2; i++) expect(await sendRefund(db, r.id, true)).toEqual({ ok: true });
    expect(refunds).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ status: "sent", providerId: "re_1" });
  });

  it("one cut off before it was sent goes out the next morning", async () => {
    await db.update(salesOrders).set({ status: "cancelled" });
    await db.insert(orderRefunds).values({ salesOrderId: so.id, amountCents: 3300 });
    expect(await sendWaitingRefunds(db)).toEqual({ waiting: 0, sent: 0 });
    expect(await sendWaitingRefunds(db, new Date(Date.now() + 3_600_000))).toEqual({ waiting: 1, sent: 1 });
    expect(refunds).toHaveLength(1);
    expect(await order()).toMatchObject({ paymentStatus: "refunded" });
  });

  it("closes a payment still open, and refunds one that went through that very moment", async () => {
    await db.update(salesOrders).set({ status: "pending", paymentStatus: "unpaid" });
    so = await order();
    Object.assign(session, { status: "open", payment_status: "unpaid", payment_intent: null });
    expect(await cancel()).toMatchObject({ cents: 0, sent: null });
    expect(session.status).toBe("expired");
    expect(await order()).toMatchObject({ status: "cancelled" });
  });

  it("a payment for an order already cancelled goes straight back, once", async () => {
    await db.update(salesOrders).set({ status: "cancelled", paymentStatus: "failed" });
    expect((await markCardPaid(db, so.id))?.status).toBe("cancelled");
    await refundLatePayment(db, so.id);
    await refundLatePayment(db, so.id);
    expect(refunds).toHaveLength(1);
  });
});

describe("sending goods back", () => {
  const deliver = async (daysAgo: number) => {
    const [d] = await db.insert(orders).values({ orderNumber: "FP-1", customerId: shop, deliveryDate: shiftDate(today, -daysAgo), address: "1 St", status: "delivered" }).returning();
    await db.update(salesOrders).set({ deliveryOrderId: d.id });
    so = await order();
  };
  const line = async (sku: string) => (await db.select().from(salesOrderItems).where(eq(salesOrderItems.sku, sku)))[0].id;
  const ask = async (over: Partial<Parameters<typeof askForReturn>[1]["request"]> = {}, customerId = shop) =>
    askForReturn(db, { customerId, userId: user, salesOrderId: so.id, request: { reason: "no_longer_needed", resolution: "refund", notes: "", lines: [{ salesOrderItemId: await line("CUP"), qty: 2 }], ...over } });

  it("follows the returns policy", async () => {
    expect(await returnOptions(db, so)).toBeNull();
    await deliver(3);
    expect(await returnOptions(db, so)).toMatchObject({ mind: true, mindUntil: shiftDate(today, 4), canRefund: true });
    await expect(ask({ lines: [{ salesOrderItemId: await line("DIM"), qty: 1 }] })).rejects.toThrow(/Frozen/);
    await expect(ask({ reason: "damaged" })).rejects.toThrow(/what's wrong/);
    await expect(ask({ lines: [{ salesOrderItemId: await line("CUP"), qty: 3 }] })).rejects.toThrow(/only 2/);
    const [other] = await db.insert(customers).values({ name: "Other" }).returning();
    await expect(ask({}, other.id)).rejects.toThrow(/not found/);
    await db.delete(orders);
    await deliver(10);
    await expect(ask()).rejects.toThrow(/7 days/);
    expect(await ask({ reason: "damaged", notes: "Crushed", lines: [{ salesOrderItemId: await line("DIM"), qty: 1 }] })).toMatchObject({ status: "asked" });
    await db.delete(customerReturns);
    await db.delete(orders);
    await deliver(40);
    expect(await returnOptions(db, so)).toBeNull();
  });

  it("is answered, checked in, and paid back to how they paid, for what came back", async () => {
    await deliver(2);
    const r = await ask();
    expect(state.mail[0]).toMatch(/^Return asked for: Noodle Boss · FP-1 · \$22\.00$/);
    // The same goods can't be asked for twice.
    await expect(ask()).rejects.toThrow(/only 0/);
    await expect(receiveCustomerReturn(db, user, r.id, [])).rejects.toThrow(/Say yes/);
    await answerReturnRequest(db, r.id, true, "Our driver will collect it.");
    await expect(answerReturnRequest(db, r.id, false, "no")).rejects.toThrow(/already/);
    const [it] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.customerReturnId, r.id));
    await receiveCustomerReturn(db, user, r.id, [{ id: it.id, receivedQty: 1, condition: "restock" }]);
    const [items] = await returnFacts(db, r.id);
    expect(receivedValue(r, items)).toBe(11);
    await completeCustomerReturn(db, user, r.id, { method: "card", reference: null }, receivedValue(r, items));
    expect(refunds).toMatchObject([{ amount: 1100 }]);
    expect((await db.select().from(customerReturns))[0]).toMatchObject({ status: "completed", refundAmount: 11, refundReference: "Stripe re_1" });
    expect(await order()).toMatchObject({ status: "confirmed", paymentStatus: "paid" });
    await expect(completeCustomerReturn(db, user, r.id, { method: "card", reference: null })).rejects.toThrow(/already/);
  });

  it("gives what wasn't charged online back as store credit", async () => {
    await deliver(2);
    // $15 of it was paid with store credit.
    session.amount_total = 1800;
    const r = await ask();
    await answerReturnRequest(db, r.id, true, null);
    const [it] = await db.select().from(customerReturnItems).where(eq(customerReturnItems.customerReturnId, r.id));
    await receiveCustomerReturn(db, user, r.id, [{ id: it.id, receivedQty: 2, condition: "restock" }]);
    await completeCustomerReturn(db, user, r.id, { method: "card", reference: null });
    expect(refunds).toMatchObject([{ amount: 1800 }]);
    expect(await creditBalance(db, shop)).toBe(4);
    expect((await db.select().from(customerReturns))[0]).toMatchObject({ refundAmount: 18, creditAmount: 4 });
    expect(await db.select().from(customerCreditTransactions)).toHaveLength(1);
  });

  it("isn't money back on an order not paid yet", async () => {
    await deliver(2);
    await db.update(salesOrders).set({ paymentStatus: "unpaid", paymentMethod: "invoice", stripeSessionId: null });
    await expect(ask()).rejects.toThrow(/hasn't been paid/);
    expect(await ask({ resolution: "credit" })).toMatchObject({ status: "asked", resolution: "credit" });
  });
});
