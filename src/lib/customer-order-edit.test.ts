import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { cartItems, customerPrices, customers, orders, products, salesOrderEvents, salesOrderItems, salesOrders, settings, users } from "./db/schema";
import { changeMyOrder, type MyLine, orderVersion } from "./customer-order-edit";
import { translate } from "./i18n";
import * as zh from "./i18n/zh";
import { changeDeadline, customerChangeBlocker, timeLeft } from "./order-changes";
import { getSettings } from "./planning";
import { recordPayment } from "./sale-payments";
import { deliveryDates, placeOrder } from "./shop";

vi.mock("next/server", () => ({ after: () => {} }));

// Customers changing their own order on the day they placed it.

const TZ = "Australia/Sydney";
// 2pm in Sydney on 17 Dec 2026 (summer time, UTC+11); midnight that night is 13:00 UTC.
const PLACED = new Date("2026-12-17T03:00:00Z");
const LATE_EVENING = new Date("2026-12-17T12:30:00Z");
const AFTER_MIDNIGHT = new Date("2026-12-17T13:00:01Z");

let db: DB;
let userId: string;
let cups: string;
let lids: string;
let straws: string;
let key = 0;

const product = async (over: Partial<typeof products.$inferInsert>) =>
  (await db.insert(products).values({ sku: `P${++key}`, name: `Product ${key}`, priceCents: 500, stock: 100, ...over }).returning())[0].id;
const stockOf = async (id: string) => (await db.select({ stock: products.stock }).from(products).where(eq(products.id, id)))[0].stock;
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];
const itemsOf = (id: string) => db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, id));

/** A customer places an order (cart → checkout) at 2pm Sydney time. */
async function placed(cart: { productId: string; qty: number; byCarton?: boolean }[], over: Partial<typeof customers.$inferInsert> = {}, method: "invoice" | "bank_transfer" = "invoice") {
  const [c] = await db.insert(customers).values({ name: `Shop ${++key}`, paymentTerms: "net30", ...over }).returning();
  await db.insert(cartItems).values(cart.map((l) => ({ customerId: c.id, ...l, byCarton: !!l.byCarton })));
  const s = await getSettings(db);
  const so = await placeOrder(db, c, userId, { idempotencyKey: `k${++key}`, method, deliveryDate: deliveryDates(s)[1], recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null }, s, false);
  await db.update(salesOrders).set({ createdAt: PLACED }).where(eq(salesOrders.id, so.id));
  return { c, so: await get(so.id) };
}

/** The customer's change, as the order page sends it (with the version it was showing). */
async function change(c: typeof customers.$inferSelect, id: string, lines: MyLine[], now = LATE_EVENING, seen?: string) {
  const so = await get(id);
  const [fresh] = await db.select().from(customers).where(eq(customers.id, c.id));
  return changeMyOrder(db, fresh, userId, id, { lines, seen: seen ?? orderVersion(so, await itemsOf(id)) }, await getSettings(db), now);
}

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, timezone: TZ, deliveryDays: [1, 2, 3, 4, 5, 6, 7], minOrderCents: 0, deliveryFeeCents: 1500, freeDeliveryOverCents: 20000 });
  [{ id: userId }] = await db.insert(users).values({ email: "shop@x.test", name: "Mei", role: "customer", passwordHash: "x" }).returning({ id: users.id });
  cups = await product({ name: "Cup 8 oz", priceCents: 1000, stock: 50 });
  lids = await product({ name: "Lid", priceCents: 200, stock: 100, packSize: "10 packets / carton", unit: "packet" });
  straws = await product({ name: "Straws", priceCents: 300, stock: 5 });
}, 30000);

describe("when an order can be changed", () => {
  const open = { status: "confirmed", paymentMethod: "invoice", paymentStatus: "unpaid", paidCents: 0, fulfilment: "new", createdAt: PLACED };

  it("is until midnight at the end of the day it was placed, in the shop's timezone", () => {
    expect(changeDeadline(PLACED, TZ).toISOString()).toBe("2026-12-17T13:00:00.000Z");
    // Placed at 11:50pm: still only ten minutes.
    expect(changeDeadline(new Date("2026-12-17T12:50:00Z"), TZ).toISOString()).toBe("2026-12-17T13:00:00.000Z");
    expect(customerChangeBlocker(open, false, TZ, LATE_EVENING)).toBeNull();
    expect(customerChangeBlocker(open, false, TZ, AFTER_MIDNIGHT)).toMatch(/until midnight/);
    expect(timeLeft(changeDeadline(PLACED, TZ), LATE_EVENING)).toBe("30m");
    expect(timeLeft(changeDeadline(PLACED, TZ), new Date("2026-12-17T09:40:00Z"))).toBe("3h 20m");
    expect(timeLeft(changeDeadline(PLACED, TZ), AFTER_MIDNIGHT)).toBeNull();
  });

  it("stops once anything is paid, for card orders, and once packing or delivery has started", () => {
    expect(customerChangeBlocker({ ...open, paymentStatus: "paid" }, false, TZ, LATE_EVENING)).toMatch(/paid/);
    expect(customerChangeBlocker({ ...open, paidCents: 100 }, false, TZ, LATE_EVENING)).toMatch(/paid/);
    expect(customerChangeBlocker({ ...open, paymentMethod: "card", status: "pending" }, false, TZ, LATE_EVENING)).toMatch(/Card orders/);
    expect(customerChangeBlocker({ ...open, fulfilment: "picking" }, false, TZ, LATE_EVENING)).toMatch(/packing/);
    expect(customerChangeBlocker(open, true, TZ, LATE_EVENING)).toMatch(/packing/);
    expect(customerChangeBlocker({ ...open, status: "cancelled" }, false, TZ, LATE_EVENING)).toMatch(/cancelled/);
    expect(customerChangeBlocker({ ...open, status: "back_order" }, false, TZ, LATE_EVENING)).toMatch(/call us/);
    // A must-pay-first order waiting for its bank transfer can still change.
    expect(customerChangeBlocker({ ...open, status: "pending", paymentMethod: "bank_transfer" }, false, TZ, LATE_EVENING)).toBeNull();
  });
});

describe("a customer changing their order", () => {
  it("adds, takes off and changes quantities; stock, totals and the delivery follow, and the office sees it", async () => {
    const { c, so } = await placed([
      { productId: cups, qty: 2 },
      { productId: straws, qty: 1 },
    ]);
    const [cupsBefore, strawsBefore, lidsBefore] = [await stockOf(cups), await stockOf(straws), await stockOf(lids)];

    const r = await change(c, so.id, [
      { productId: cups, qty: 5, byCarton: false },
      { productId: lids, qty: 2, byCarton: true },
    ]);
    expect(r.changed).toBe(true);

    expect(await stockOf(cups)).toBe(cupsBefore - 3);
    expect(await stockOf(straws)).toBe(strawsBefore + 1);
    expect(await stockOf(lids)).toBe(lidsBefore - 20);
    const lines = await itemsOf(so.id);
    expect(lines.map((l) => [l.name, l.qty]).sort()).toEqual([
      ["Cup 8 oz", 5],
      ["Lid", 20],
    ]);
    const after = await get(so.id);
    // 5 × $10 + 2 cartons × $20 = $90, plus $15 delivery (under $200), plus GST.
    expect(after).toMatchObject({ subtotalCents: 9000, deliveryFeeCents: 1500, gstCents: 1050, totalCents: 11550 });
    expect(after.customerChangedAt).toBeInstanceOf(Date);
    const [delivery] = await db.select().from(orders).where(eq(orders.id, after.deliveryOrderId!));
    expect(delivery.demand).toBe(25);

    const [event] = await db.select().from(salesOrderEvents).where(and(eq(salesOrderEvents.salesOrderId, so.id), eq(salesOrderEvents.kind, "customer_edited")));
    expect(event.userId).toBe(userId);
    expect(event.detail).toContain("Cup 8 oz 2 → 5");
    expect(event.detail).toContain("+ Lid × 20");
    expect(event.detail).toContain("− Straws");
  });

  it("keeps the price a line was ordered at, prices new lines at the customer's own price, and drops the delivery fee over the threshold", async () => {
    const { c, so } = await placed([{ productId: cups, qty: 1 }]);
    await db.update(products).set({ priceCents: 1200 }).where(eq(products.id, cups));
    await db.insert(customerPrices).values({ customerId: c.id, productId: lids, priceCents: 150 });
    await change(c, so.id, [
      { productId: cups, qty: 19, byCarton: false },
      { productId: lids, qty: 4, byCarton: false },
    ]);
    const lines = await itemsOf(so.id);
    expect(lines.find((l) => l.productId === cups)?.unitPriceCents).toBe(1000);
    expect(lines.find((l) => l.productId === lids)?.unitPriceCents).toBe(150);
    // $190 + $6 = $196: still under $200, so delivery stays.
    expect((await get(so.id)).deliveryFeeCents).toBe(1500);
    await change(c, so.id, [
      { productId: cups, qty: 20, byCarton: false },
      { productId: lids, qty: 4, byCarton: false },
    ]);
    expect(await get(so.id)).toMatchObject({ subtotalCents: 20600, deliveryFeeCents: 0 });
    await db.update(products).set({ priceCents: 1000 }).where(eq(products.id, cups));
  });

  it("is refused after midnight, once paid, or when the office changed the order meanwhile; nothing moves", async () => {
    const { c, so } = await placed([{ productId: cups, qty: 2 }]);
    const stock = await stockOf(cups);
    const more = [{ productId: cups, qty: 3, byCarton: false }];
    await expect(change(c, so.id, more, AFTER_MIDNIGHT)).rejects.toThrow(/until midnight/);
    await expect(change(c, so.id, more, LATE_EVENING, "an older page")).rejects.toThrow(/just been changed/);
    await recordPayment(db, so.id, { amountCents: 500, method: "bank_transfer", paidOn: "2026-12-17" }, "2026-12-17", null);
    await expect(change(c, so.id, more)).rejects.toThrow(/paid/);
    expect(await stockOf(cups)).toBe(stock);
    expect((await itemsOf(so.id))[0].qty).toBe(2);
  });

  it("is refused once the warehouse has started on it, or for another shop's order", async () => {
    const { c, so } = await placed([{ productId: cups, qty: 2 }]);
    await db.update(salesOrders).set({ fulfilment: "picking" }).where(eq(salesOrders.id, so.id));
    await expect(change(c, so.id, [{ productId: cups, qty: 3, byCarton: false }])).rejects.toThrow(/packing/);
    const other = await placed([{ productId: cups, qty: 1 }]);
    await expect(change(c, other.so.id, [{ productId: cups, qty: 3, byCarton: false }])).rejects.toThrow(/not found/);
  });

  it("can't add more than is on the shelf, empty the order, or go under the minimum", async () => {
    const { c, so } = await placed([{ productId: straws, qty: 2 }]);
    // 3 left on the shelf on top of the 2 this order holds.
    const left = await stockOf(straws);
    await expect(change(c, so.id, [{ productId: straws, qty: 2 + left + 1, byCarton: false }])).rejects.toThrow(/only \d+ more in stock/);
    await change(c, so.id, [{ productId: straws, qty: 2 + left, byCarton: false }]);
    expect(await stockOf(straws)).toBe(0);
    await expect(change(c, so.id, [])).rejects.toThrow(/at least one product/);

    await db.update(settings).set({ minOrderCents: 5000 }).where(eq(settings.id, 1));
    const big = await placed([{ productId: cups, qty: 6 }]);
    await expect(change(big.c, big.so.id, [{ productId: cups, qty: 4, byCarton: false }])).rejects.toThrow(/minimum order/);
    await change(big.c, big.so.id, [{ productId: cups, qty: 7, byCarton: false }]);
    await db.update(settings).set({ minOrderCents: 0 }).where(eq(settings.id, 1));
  });

  it("does nothing when nothing changed", async () => {
    const { c, so } = await placed([{ productId: cups, qty: 2 }]);
    expect(await change(c, so.id, [{ productId: cups, qty: 2, byCarton: false }])).toMatchObject({ changed: false });
    expect((await get(so.id)).customerChangedAt).toBeNull();
  });

  it("keeps within the credit limit on account", async () => {
    const { c, so } = await placed([{ productId: cups, qty: 1 }], { creditLimitCents: 5000 });
    await expect(change(c, so.id, [{ productId: cups, qty: 5, byCarton: false }])).rejects.toThrow(/credit limit/);
    await change(c, so.id, [{ productId: cups, qty: 2, byCarton: false }]);
  });
});

describe("in Chinese", () => {
  it("translates the messages", () => {
    expect(translate(zh, "Order SO-1042 updated")).toBe("订单 SO-1042 已更新");
    expect(translate(zh, "Straws: only 3 more in stock.")).toBe("Straws：库存只能再加 3。");
    expect(translate(zh, "Add, remove or change products until midnight tonight · {left} left", { left: "3h 20m" })).toContain("还剩 3h 20m");
  });
});
