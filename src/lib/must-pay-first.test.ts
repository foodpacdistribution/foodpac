import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { cartItems, customers, deliveryEvents, orders, products, salesOrders, settings, users } from "./db/schema";
import { shipStage } from "./money";
import { markDeliveredByOffice } from "./office-delivery";
import { getSettings } from "./planning";
import { recordPayment } from "./sale-payments";
import { allowedMethods, confirmOrder, deliveryDates, placeOrder } from "./shop";
import { createStaffOrder } from "./staff-orders";

vi.mock("next/server", () => ({ after: () => {} }));

// Customers who must pay before their order goes ahead, and the office marking orders delivered.

let db: DB;
let userId: string;
let cups: string;
let key = 0;

const customer = async (over: Partial<typeof customers.$inferInsert> = {}) => (await db.insert(customers).values({ name: `Shop ${++key}`, ...over }).returning())[0];
const checkout = async (c: typeof customers.$inferSelect, method: "card" | "bank_transfer" | "invoice") => {
  await db.insert(cartItems).values({ customerId: c.id, productId: cups, qty: 2 });
  const s = await getSettings(db);
  return placeOrder(
    db,
    c,
    userId,
    { idempotencyKey: `k${++key}`, method, deliveryDate: deliveryDates(s)[0], recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null },
    s,
    true,
  );
};
const today = "2026-12-06";
const staffOrder = (customerId: string, method: "invoice" | "bank_transfer" = "bank_transfer") =>
  createStaffOrder(
    db,
    userId,
    { customerId, deliveryDate: "2026-12-08", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0, lines: [{ productId: cups, qty: 1, unitPriceCents: 1000 }], method, idempotencyKey: `s${++key}` },
    today,
  );
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, deliveryDays: [0, 1, 2, 3, 4, 5, 6], minOrderCents: 0, deliveryFeeCents: 0 });
  [{ id: userId }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 5000, stock: 1000 }).returning({ id: products.id });
}, 30000);

describe("a customer who must pay first", () => {
  it("can't pay by invoice, even on invoice terms", async () => {
    const c = await customer({ paymentTerms: "net30", mustPayFirst: true });
    expect(allowedMethods(c, true)).toEqual(["card", "bank_transfer"]);
    expect(allowedMethods({ ...c, mustPayFirst: false }, true)).toContain("invoice");
    await expect(checkout(c, "invoice")).rejects.toThrow(/isn't available/);
  });

  it("waits for a bank transfer: pending, no delivery, no tax invoice, until paid and confirmed", async () => {
    const c = await customer({ mustPayFirst: true });
    const so = await checkout(c, "bank_transfer");
    expect(so).toMatchObject({ status: "pending", invoiceStatus: "proforma", invoicedAt: null, deliveryOrderId: null });
    await recordPayment(db, so.id, { amountCents: so.totalCents, method: "bank_transfer", paidOn: today }, today, userId);
    await confirmOrder(db, so.id);
    const after = await get(so.id);
    expect(after).toMatchObject({ status: "confirmed", paymentStatus: "paid", invoiceStatus: "final" });
    expect(after.deliveryOrderId).not.toBeNull();
  });

  it("is confirmed straight away like anyone else when they're not set to pay first", async () => {
    const so = await checkout(await customer(), "bank_transfer");
    expect(so).toMatchObject({ status: "confirmed", invoiceStatus: "final" });
    expect(so.invoicedAt).toBeInstanceOf(Date);
  });

  it("waits the same way when staff enter the order, and can't be put on invoice", async () => {
    const c = await customer({ mustPayFirst: true });
    await expect(staffOrder(c.id, "invoice")).rejects.toThrow(/must pay before ordering/);
    const so = await staffOrder(c.id);
    expect(so).toMatchObject({ status: "pending", deliveryOrderId: null });
    expect((await staffOrder((await customer()).id)).status).toBe("confirmed");
  });
});

describe("the office marking orders delivered", () => {
  it("records the delivery without a signature, as shipped and delivered, once", async () => {
    const so = await staffOrder((await customer()).id);
    expect(shipStage((await get(so.id)).fulfilment, "pending")).toBe("to_ship");
    const r = await markDeliveredByOffice(db, [so.id], userId);
    expect(r).toEqual({ done: 1, skipped: [] });
    const [d] = await db.select().from(orders).where(eq(orders.id, so.deliveryOrderId!));
    expect(d.status).toBe("delivered");
    const fresh = await get(so.id);
    expect(fresh.fulfilment).toBe("loaded");
    expect(shipStage(fresh.fulfilment, d.status)).toBe("delivered");
    expect(await db.select().from(deliveryEvents).where(eq(deliveryEvents.orderId, d.id))).toMatchObject([{ type: "delivered", userId, note: "Marked delivered by the office" }]);
    // Again: nothing more happens.
    expect((await markDeliveredByOffice(db, [so.id], userId)).skipped).toEqual([{ number: so.number, reason: "Already delivered." }]);
  });

  it("leaves out orders that aren't confirmed", async () => {
    const pending = await staffOrder((await customer({ mustPayFirst: true })).id);
    expect(await markDeliveredByOffice(db, [pending.id], userId)).toEqual({ done: 0, skipped: [{ number: pending.number, reason: "Confirm the order first." }] });
  });
});

describe("shipping status", () => {
  it("folds the warehouse steps into not shipped → shipped → delivered", () => {
    expect(["new", "picking", "packed"].map((f) => shipStage(f, "planned"))).toEqual(["to_ship", "to_ship", "to_ship"]);
    expect(shipStage("loaded", "planned")).toBe("shipped");
    expect(shipStage("packed", "dispatched")).toBe("shipped");
    expect(shipStage("packed", "out_for_delivery")).toBe("shipped");
    expect(shipStage("loaded", "delivered")).toBe("delivered");
    expect(shipStage("loaded", "failed")).toBe("failed");
    expect(shipStage("new", null)).toBe("to_ship");
  });
});
