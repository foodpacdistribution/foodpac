import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { declineBackOrder, deliverBackOrder, splitBackOrder, splitBlocker, splitWaiting } from "./back-orders";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, inventoryMovements, orders, products, salesOrderItems, salesOrders, salesPayments, settings, users } from "./db/schema";
import { recordPayment } from "./sale-payments";
import { creditBalance } from "./credit";
import { shippingFor, shippingOf } from "./delivery-state";
import { createStaffOrder, type StaffLine } from "./staff-orders";
import { fillWaiting } from "./stock-allocation";

vi.mock("next/server", () => ({ after: () => {} }));

// Goods waiting for stock split off onto a back order, which is invoiced and sent once they're in.

let db: DB;
let userId: string;
let key = 0;
const today = "2026-12-06";

const product = async (sku: string, stock: number, over: Partial<typeof products.$inferInsert> = {}) =>
  (
    await db
      .insert(products)
      .values({
        sku,
        name: `Product ${sku}`,
        priceCents: 1000,
        stock,
        gst: true,
        ...over,
      })
      .returning()
  )[0].id;
const customer = async (over: Partial<typeof customers.$inferInsert> = {}) =>
  (
    await db
      .insert(customers)
      .values({ name: `Shop ${++key}`, paymentTerms: "net14", ...over })
      .returning()
  )[0];
const order = async (customerId: string, lines: StaffLine[], deliveryFeeCents = 0, method: "invoice" | "bank_transfer" = "invoice") =>
  createStaffOrder(
    db,
    userId,
    {
      customerId,
      deliveryDate: "2026-12-08",
      recipient: "Mei",
      phone: null,
      address: "1 Main St",
      instructions: null,
      windowStartMin: null,
      windowEndMin: null,
      notes: null,
      deliveryFeeCents,
      lines,
      method,
      idempotencyKey: `o${++key}`,
    },
    today,
  );
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];
const lines = async (id: string) =>
  (await db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, id)).orderBy(asc(salesOrderItems.sku))).map((l) => ({
    sku: l.sku,
    qty: l.qty,
    waiting: l.backorderQty,
    lineCents: l.lineCents,
  }));
const receive = async (productId: string, qty: number) => {
  const [p] = await db.select().from(products).where(eq(products.id, productId));
  await db
    .update(products)
    .set({ stock: p.stock + qty })
    .where(eq(products.id, productId));
  return fillWaiting(db, [productId]);
};

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({
    id: 1,
    deliveryDays: [0, 1, 2, 3, 4, 5, 6],
    minOrderCents: 0,
    deliveryFeeCents: 0,
  });
  [{ id: userId }] = await db
    .insert(users)
    .values({
      email: "office@x.test",
      name: "Office",
      role: "admin",
      passwordHash: "x",
    })
    .returning({ id: users.id });
}, 30000);

describe("splitting off a back order", () => {
  it("keeps what's in stock on the order and its invoice, and moves the rest to a back order", async () => {
    const a = await product("A1", 8);
    const b = await product("B1", 10);
    const c = await customer();
    const so = await order(
      c.id,
      [
        { productId: a, qty: 10, unitPriceCents: 1000 },
        { productId: b, qty: 5, unitPriceCents: 2000 },
      ],
      1500,
    );
    expect(await lines(so.id)).toEqual([
      { sku: "A1", qty: 10, waiting: 2, lineCents: 10000 },
      { sku: "B1", qty: 5, waiting: 0, lineCents: 10000 },
    ]);

    const back = await splitBackOrder(db, so.id, userId);
    // The order: 8 of A and 5 of B, with its delivery fee; GST on all of it.
    expect(await lines(so.id)).toEqual([
      { sku: "A1", qty: 8, waiting: 0, lineCents: 8000 },
      { sku: "B1", qty: 5, waiting: 0, lineCents: 10000 },
    ]);
    const now = await get(so.id);
    expect(now).toMatchObject({
      status: "confirmed",
      invoiceStatus: "final",
      subtotalCents: 18000,
      deliveryFeeCents: 1500,
      gstCents: 1950,
      totalCents: 21450,
    });
    expect(now.invoiceChangedAt).toBeInstanceOf(Date);
    const [d] = await db.select().from(orders).where(eq(orders.id, so.deliveryOrderId!));
    expect(d.demand).toBe(13);

    // The back order: the 2 waiting, no fee, no tax invoice, no delivery; ordered when the original was.
    expect(await lines(back.id)).toEqual([{ sku: "A1", qty: 2, waiting: 2, lineCents: 2000 }]);
    expect(back).toMatchObject({
      status: "back_order",
      backOrderOf: so.id,
      invoiceStatus: "proforma",
      invoicedAt: null,
      deliveryOrderId: null,
      dueDate: null,
      paymentStatus: "unpaid",
      paymentMethod: "invoice",
      subtotalCents: 2000,
      deliveryFeeCents: 0,
      gstCents: 200,
      totalCents: 2200,
      customerId: c.id,
      address: "1 Main St",
    });
    expect(back.number).not.toBe(so.number);
    expect(back.createdAt.getTime()).toBe(so.createdAt.getTime());
  });

  it("says why when there's nothing to split", async () => {
    const line = (qty: number, backorderQty: number) => [{ id: "a", qty, backorderQty }];
    expect(splitBlocker({ status: "confirmed" }, line(3, 0))).toMatch(/Nothing on this order is waiting/);
    expect(splitBlocker({ status: "confirmed" }, line(3, 3))).toMatch(/still waiting for stock/);
    expect(splitBlocker({ status: "pending" }, line(3, 1))).toMatch(/confirmed/);
    expect(splitBlocker({ status: "confirmed" }, line(3, 1))).toBeNull();
    // By hand: something ticked, and not all of it.
    expect(splitBlocker({ status: "confirmed" }, line(3, 0), [])).toMatch(/Tick/);
    expect(splitBlocker({ status: "confirmed" }, line(3, 0), [{ itemId: "a", qty: 3 }])).toMatch(/everything/);
    expect(splitBlocker({ status: "confirmed" }, line(3, 0), [{ itemId: "a", qty: 2 }])).toBeNull();
    const so = await order((await customer()).id, [{ productId: await product("C1", 5), qty: 2, unitPriceCents: 500 }]);
    await expect(splitBackOrder(db, so.id, userId)).rejects.toThrow(/Nothing on this order is waiting/);
  });

  it("moves money received beyond what's left onto the back order", async () => {
    const p = await product("D1", 1);
    const so = await order((await customer()).id, [{ productId: p, qty: 3, unitPriceCents: 1000 }], 0, "bank_transfer");
    // $33.00 due; $25.00 received in two payments.
    await recordPayment(db, so.id, { amountCents: 1000, method: "bank_transfer", paidOn: "2026-12-01" }, today, userId);
    await recordPayment(db, so.id, { amountCents: 1500, method: "bank_transfer", paidOn: today, reference: "r2" }, today, userId);
    const back = await splitBackOrder(db, so.id, userId);
    // What's left is $11.00, now paid; the other $14.00 goes with the goods ($22.00 back order).
    expect(await get(so.id)).toMatchObject({ totalCents: 1100, paidCents: 1100, paymentStatus: "paid" });
    expect(await get(back.id)).toMatchObject({ totalCents: 2200, paidCents: 1400, paymentStatus: "unpaid" });
    const pays = await db.select().from(salesPayments).orderBy(asc(salesPayments.createdAt));
    const sums = (id: string) => pays.filter((x) => x.salesOrderId === id && !x.voidedAt).reduce((t, x) => t + x.amountCents, 0);
    expect([sums(so.id), sums(back.id)]).toEqual([1100, 1400]);
    // The newest payment moved first: part of it stays, the rest is a copy on the back order.
    expect(pays.find((x) => x.salesOrderId === back.id)).toMatchObject({ reference: "r2", paidOn: today, notes: expect.stringMatching(/Part of a payment for SO-/) });
  });

  it("splits ticked goods off by hand, paid or not, writing off what wasn't on the shelf", async () => {
    const p = await product("T1", 5);
    const q = await product("T2", 5);
    const so = await order((await customer()).id, [
      { productId: p, qty: 3, unitPriceCents: 1000 },
      { productId: q, qty: 2, unitPriceCents: 500 },
    ], 0, "bank_transfer");
    await recordPayment(db, so.id, { method: "bank_transfer", paidOn: today }, today, userId);
    expect((await get(so.id)).paymentStatus).toBe("paid");
    const stock = async () => (await db.select({ stock: products.stock }).from(products).where(eq(products.id, p)))[0].stock;
    expect(await stock()).toBe(2);
    const back = await splitBackOrder(db, so.id, userId, [{ itemId: (await db.select().from(salesOrderItems).where(eq(salesOrderItems.productId, p)))[0].id, qty: 2 }]);
    expect(await lines(so.id)).toEqual([
      { sku: "T1", qty: 1, waiting: 0, lineCents: 1000 },
      { sku: "T2", qty: 2, waiting: 0, lineCents: 1000 },
    ]);
    // The two that weren't there wait for new stock on the back order, already paid for.
    expect(await lines(back.id)).toEqual([{ sku: "T1", qty: 2, waiting: 2, lineCents: 2000 }]);
    expect(await get(so.id)).toMatchObject({ totalCents: 2200, paidCents: 2200, paymentStatus: "paid" });
    expect(await get(back.id)).toMatchObject({ status: "back_order", totalCents: 2200, paidCents: 2200, paymentStatus: "paid" });
    // Stock doesn't change (they were never on the shelf), and the history says so.
    expect(await stock()).toBe(2);
    const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.productId, p)).orderBy(asc(inventoryMovements.createdAt));
    expect(moves.slice(-2).map((m) => [m.movementType, m.qty])).toEqual([["sale_released", 2], ["adjustment", -2]]);
    // Stock that comes in goes to the back order.
    await receive(p, 2);
    expect(await lines(back.id)).toEqual([{ sku: "T1", qty: 2, waiting: 0, lineCents: 2000 }]);
    // And a paid back order goes out even for a customer who must pay first.
    await db.update(customers).set({ mustPayFirst: true }).where(eq(customers.id, so.customerId));
    expect((await deliverBackOrder(db, back.id, "2026-12-09", today, userId)).so.status).toBe("confirmed");
  });

  it("splits a card order: both halves stay paid", async () => {
    const p = await product("V1", 1);
    const so = await order((await customer()).id, [{ productId: p, qty: 3, unitPriceCents: 1000 }]);
    await db.update(salesOrders).set({ paymentMethod: "card", paymentStatus: "paid", paidAt: new Date("2026-12-05T01:00:00Z"), stripeSessionId: "cs_test_1" }).where(eq(salesOrders.id, so.id));
    const back = await splitBackOrder(db, so.id, userId);
    expect(await get(so.id)).toMatchObject({ totalCents: 1100, paymentStatus: "paid" });
    expect(await get(back.id)).toMatchObject({ totalCents: 2200, paymentStatus: "paid", paymentMethod: "card", stripeSessionId: "cs_test_1", paidAt: new Date("2026-12-05T01:00:00Z") });
  });

  it("prices a carton line by the unit when the waiting part isn't whole cartons", async () => {
    const p = await product("E1", 25, { packSize: "10 / carton", unit: "pcs" });
    const so = await order((await customer()).id, [{ productId: p, qty: 3, unitPriceCents: 5000, by: "carton" }]);
    expect(await lines(so.id)).toEqual([{ sku: "E1", qty: 30, waiting: 5, lineCents: 15000 }]);
    const back = await splitBackOrder(db, so.id, userId);
    expect(await lines(so.id)).toEqual([{ sku: "E1", qty: 25, waiting: 0, lineCents: 12500 }]);
    expect(await lines(back.id)).toEqual([{ sku: "E1", qty: 5, waiting: 5, lineCents: 2500 }]);
    const [kept] = await db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id));
    expect(kept).toMatchObject({
      perCarton: null,
      cartonPriceCents: null,
      unitPriceCents: 500,
    });
  });
});

describe("sending a back order", () => {
  it("keeps its place in the queue for stock, then goes out with its own tax invoice", async () => {
    const p = await product("F1", 2);
    const first = await customer();
    const so = await order(first.id, [{ productId: p, qty: 5, unitPriceCents: 1000 }]);
    const back = await splitBackOrder(db, so.id, userId);
    // Someone orders the same product later: they wait behind the back order.
    const later = await order((await customer()).id, [{ productId: p, qty: 2, unitPriceCents: 1000 }]);

    await expect(deliverBackOrder(db, back.id, "2026-12-09", today, userId)).rejects.toThrow(/None of it is in stock/);
    const filled = await receive(p, 4);
    expect(filled.map((f) => [f.number, f.qty])).toEqual([
      [back.number, 3],
      [later.number, 1],
    ]);

    await expect(deliverBackOrder(db, back.id, "2026-12-01", today, userId)).rejects.toThrow(/past/);
    const r = await deliverBackOrder(db, back.id, "2026-12-09", today, userId);
    expect(r.rest).toBeNull();
    expect(r.so).toMatchObject({
      status: "confirmed",
      invoiceStatus: "final",
      deliveryDate: "2026-12-09",
      dueDate: "2026-12-23",
    });
    expect(r.so.invoicedAt).toBeInstanceOf(Date);
    const [d] = await db.select().from(orders).where(eq(orders.id, r.so.deliveryOrderId!));
    expect(d).toMatchObject({
      orderNumber: back.number,
      deliveryDate: "2026-12-09",
      demand: 3,
    });
    await expect(deliverBackOrder(db, back.id, "2026-12-09", today, userId)).rejects.toThrow(/isn't a back order/);
  });

  it("sends what's in and splits the rest onto another back order", async () => {
    const a = await product("G1", 0);
    const b = await product("H1", 0);
    const so = await order((await customer()).id, [
      { productId: a, qty: 2, unitPriceCents: 1000 },
      { productId: b, qty: 2, unitPriceCents: 1000 },
      { productId: await product("I1", 5), qty: 1, unitPriceCents: 1000 },
    ]);
    const back = await splitBackOrder(db, so.id, userId);
    await receive(a, 2);
    const r = await deliverBackOrder(db, back.id, "2026-12-09", today, userId);
    expect(await lines(back.id)).toEqual([{ sku: "G1", qty: 2, waiting: 0, lineCents: 2000 }]);
    expect(r.so).toMatchObject({ status: "confirmed", totalCents: 2200 });
    expect(r.rest).toMatchObject({
      status: "back_order",
      backOrderOf: back.id,
      totalCents: 2200,
    });
    expect(await lines(r.rest!.id)).toEqual([{ sku: "H1", qty: 2, waiting: 2, lineCents: 2000 }]);
  });

  it("waits for payment when the customer must pay first", async () => {
    const p = await product("J1", 0);
    const c = await customer();
    const so = await order(
      c.id,
      [
        { productId: p, qty: 1, unitPriceCents: 1000 },
        { productId: await product("K1", 5), qty: 1, unitPriceCents: 1000 },
      ],
      0,
      "bank_transfer",
    );
    // Set to pay first after the order was taken.
    await db.update(customers).set({ mustPayFirst: true }).where(eq(customers.id, c.id));
    const back = await splitBackOrder(db, so.id, userId);
    await receive(p, 1);
    await expect(deliverBackOrder(db, back.id, "2026-12-09", today, userId)).rejects.toThrow(/must pay before ordering/);
    await recordPayment(db, back.id, { amountCents: back.totalCents, method: "bank_transfer", paidOn: today }, today, userId);
    expect((await deliverBackOrder(db, back.id, "2026-12-09", today, userId)).so.status).toBe("confirmed");
  });
});

describe("splitting when orders are shipped", () => {
  it("splits each order that has goods waiting, and says which it couldn't", async () => {
    const p = await product("L1", 1);
    const waiting = await order((await customer()).id, [{ productId: p, qty: 2, unitPriceCents: 1000 }]);
    const allIn = await order((await customer()).id, [{ productId: await product("M1", 9), qty: 2, unitPriceCents: 1000 }]);
    const none = await order((await customer()).id, [{ productId: p, qty: 3, unitPriceCents: 1000 }]);
    const r = await splitWaiting(db, [waiting.id, allIn.id, none.id], userId);
    expect(r.made).toEqual([{ from: waiting.number, number: expect.stringMatching(/^SO-/) }]);
    expect(r.kept).toEqual([{ number: none.number, reason: expect.stringMatching(/still waiting/) }]);
    expect(await lines(waiting.id)).toEqual([{ sku: "L1", qty: 1, waiting: 0, lineCents: 1000 }]);
  });
});

describe("delivery state on the invoice", () => {
  const deliver = async (id: string) => {
    const so = await get(id);
    await db.update(orders).set({ status: "delivered" }).where(eq(orders.id, so.deliveryOrderId!));
  };
  it("is not delivered, then partly (naming what's still to come), then delivered in full", async () => {
    const a = await product("W1", 0);
    const so = await order((await customer()).id, [
      { productId: a, qty: 2, unitPriceCents: 1000 },
      { productId: await product("W2", 5), qty: 1, unitPriceCents: 1000 },
    ]);
    expect((await shippingOf(db, await get(so.id))).state).toBe("not_delivered");
    const back = await splitBackOrder(db, so.id, userId);
    await deliver(so.id);
    expect(await shippingOf(db, await get(so.id))).toEqual({
      state: "partly",
      still: [{ id: back.id, number: back.number, items: [{ name: "Product W1", qty: 2, unit: "carton" }] }],
    });
    // The back order goes out and arrives: nothing more to come.
    await receive(a, 2);
    const sent = await deliverBackOrder(db, back.id, "2026-12-09", today, userId);
    expect((await shippingOf(db, await get(so.id))).state).toBe("partly");
    await deliver(sent.so.id);
    expect(await shippingOf(db, await get(so.id))).toEqual({ state: "delivered", still: [] });
    const many = await shippingFor(db, [await get(so.id), await get(back.id)]);
    expect([...many.values()].map((x) => x.state)).toEqual(["delivered", "delivered"]);
  });
});

describe("a back order the customer doesn't want", () => {
  it("is cancelled, its held stock goes to the next order waiting, and what was paid becomes store credit", async () => {
    const p = await product("Y1", 1);
    const c = await customer();
    const so = await order(c.id, [{ productId: p, qty: 3, unitPriceCents: 1000 }], 0, "bank_transfer");
    await recordPayment(db, so.id, { method: "bank_transfer", paidOn: today }, today, userId);
    const back = await splitBackOrder(db, so.id, userId);
    expect(await get(back.id)).toMatchObject({ paidCents: 2200, paymentStatus: "paid" });
    // Someone else orders after; stock comes in and goes to the back order first.
    const later = await order((await customer()).id, [{ productId: p, qty: 2, unitPriceCents: 1000 }]);
    await receive(p, 2);
    expect(await lines(back.id)).toEqual([{ sku: "Y1", qty: 2, waiting: 0, lineCents: 2000 }]);
    const r = await declineBackOrder(db, back.id, userId);
    expect(r.creditCents).toBe(2200);
    expect(await get(back.id)).toMatchObject({ status: "cancelled", paidCents: 0, paymentStatus: "refunded" });
    expect(await creditBalance(db, c.id)).toBe(22); // in dollars
    // The two units go to the next order waiting.
    expect(await lines(later.id)).toEqual([{ sku: "Y1", qty: 2, waiting: 0, lineCents: 2000 }]);
    await expect(declineBackOrder(db, back.id, userId)).rejects.toThrow(/isn't a back order/);
  });
});
