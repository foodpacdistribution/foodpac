import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { cartItems, customers, orders, products, salesOrders, settings, users } from "./db/schema";
import { markDeliveredByOffice } from "./office-delivery";
import { getSettings } from "./planning";
import { deliveryDates, placeOrder, quote } from "./shop";
import { createStaffOrder, updateStaffOrder } from "./staff-orders";

vi.mock("next/server", () => ({ after: () => {} }));

// Customers collecting their order from the warehouse instead of having it delivered.

const WAREHOUSE = "81 Pentex St, Salisbury QLD 4107";

let db: DB;
let userId: string;
let cups: string;
let key = 0;

const customer = async () => (await db.insert(customers).values({ name: `Shop ${++key}` }).returning())[0];
const checkout = async (c: typeof customers.$inferSelect, pickup: boolean) => {
  await db.insert(cartItems).values({ customerId: c.id, productId: cups, qty: 2 });
  const s = await getSettings(db);
  return placeOrder(
    db,
    c,
    userId,
    { idempotencyKey: `k${++key}`, method: "bank_transfer", deliveryDate: deliveryDates(s)[0], recipient: "Mei", phone: "0400 000 000", address: pickup ? "" : "1 Main St", instructions: pickup ? null : "Back door", windowStartMin: pickup ? null : 600, windowEndMin: null, notes: null, pickup },
    s,
    true,
  );
};
const deliveryOf = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, deliveryDays: [0, 1, 2, 3, 4, 5, 6], minOrderCents: 0, deliveryFeeCents: 1500, freeDeliveryOverCents: 30000, contactAddress: WAREHOUSE });
  [{ id: userId }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 5000, stock: 1000 }).returning({ id: products.id });
}, 30000);

describe("pickup", () => {
  it("has no delivery fee, whatever the order comes to", async () => {
    const s = await getSettings(db);
    expect(quote([{ lineCents: 10000, gst: true }], s).deliveryFeeCents).toBe(1500);
    const q = quote([{ lineCents: 10000, gst: true }], s, { pickup: true });
    expect(q).toMatchObject({ deliveryFeeCents: 0, gstCents: 1000, totalCents: 11000 });
  });

  it("is placed with the warehouse's address, no window or instructions, and stays off the vans", async () => {
    const so = await checkout(await customer(), true);
    expect(so).toMatchObject({ pickup: true, deliveryFeeCents: 0, totalCents: 11000, address: WAREHOUSE, instructions: null, windowStartMin: null, recipient: "Mei" });
    const d = await deliveryOf(so.deliveryOrderId!);
    expect(d).toMatchObject({ pickup: true, address: WAREHOUSE, notes: "Collected by Mei" });
  });

  it("leaves a delivered order as it was", async () => {
    const so = await checkout(await customer(), false);
    expect(so).toMatchObject({ pickup: false, deliveryFeeCents: 1500, address: "1 Main St", windowStartMin: 600 });
    expect((await deliveryOf(so.deliveryOrderId!)).pickup).toBe(false);
  });

  it("is marked collected by the office like a delivery", async () => {
    const so = await checkout(await customer(), true);
    const r = await markDeliveredByOffice(db, [so.id], userId);
    expect(r.done).toBe(1);
    expect((await deliveryOf(so.deliveryOrderId!)).status).toBe("delivered");
  });

  it("isn't offered without a business address to collect from", async () => {
    await db.update(settings).set({ contactAddress: "" });
    try {
      const c = await customer();
      await expect(checkout(c, true)).rejects.toThrow(/Pickup isn't available/);
      // Nothing was placed: the cart is still there.
      expect(await db.select().from(salesOrders).where(eq(salesOrders.customerId, c.id))).toHaveLength(0);
    } finally {
      await db.update(settings).set({ contactAddress: WAREHOUSE });
    }
  });
});

describe("pickup entered by staff", () => {
  const today = "2026-12-21";
  const base = { deliveryDate: "2026-12-22", recipient: "Mei", phone: null, instructions: null, windowStartMin: null, windowEndMin: null, notes: null };
  const lines = () => [{ productId: cups, qty: 1, unitPriceCents: 5000 }];

  it("goes on the order and its delivery record", async () => {
    const c = await customer();
    const so = await createStaffOrder(db, userId, { ...base, lines: lines(), customerId: c.id, address: WAREHOUSE, deliveryFeeCents: 0, pickup: true, method: "bank_transfer", idempotencyKey: `s${++key}` }, today);
    expect(so).toMatchObject({ pickup: true, deliveryFeeCents: 0 });
    expect(await deliveryOf(so.deliveryOrderId!)).toMatchObject({ pickup: true, notes: "Collected by Mei" });
  });

  it("turns a planned delivery into a pickup, off its route, and back", async () => {
    const c = await customer();
    const so = await createStaffOrder(db, userId, { ...base, lines: lines(), customerId: c.id, address: "1 Main St", deliveryFeeCents: 1500, method: "bank_transfer", idempotencyKey: `s${++key}` }, today);
    await db.update(orders).set({ status: "planned" }).where(eq(orders.id, so.deliveryOrderId!));
    await updateStaffOrder(db, so.id, { ...base, lines: lines(), address: WAREHOUSE, deliveryFeeCents: 0, pickup: true }, today);
    expect((await db.select().from(salesOrders).where(eq(salesOrders.id, so.id)))[0]).toMatchObject({ pickup: true, deliveryFeeCents: 0, address: WAREHOUSE });
    expect(await deliveryOf(so.deliveryOrderId!)).toMatchObject({ pickup: true, status: "pending", address: WAREHOUSE });
    await updateStaffOrder(db, so.id, { ...base, lines: lines(), address: "1 Main St", deliveryFeeCents: 1500, pickup: false }, today);
    expect(await deliveryOf(so.deliveryOrderId!)).toMatchObject({ pickup: false, address: "1 Main St", geocodeStatus: "pending", notes: "Deliver to Mei" });
  });

  it("can't switch once the goods have gone", async () => {
    const c = await customer();
    const so = await createStaffOrder(db, userId, { ...base, lines: lines(), customerId: c.id, address: "1 Main St", deliveryFeeCents: 1500, method: "bank_transfer", idempotencyKey: `s${++key}` }, today);
    await db.update(orders).set({ status: "dispatched" }).where(eq(orders.id, so.deliveryOrderId!));
    await expect(updateStaffOrder(db, so.id, { ...base, lines: lines(), address: "1 Main St", deliveryFeeCents: 0, pickup: true }, today)).rejects.toThrow(/shipped/);
  });
});
