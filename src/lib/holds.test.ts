import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { deliverBackOrder } from "./back-orders";
import { customerCarts } from "./customer-carts";
import { changeMyOrder } from "./customer-order-edit";
import { type DB, schema } from "./db";
import { cartItems, customerPrices, customers, depots, drivers, orders, plans, products, routes, routeStops, salesOrders, settings, users, userShops } from "./db/schema";
import { assertShippable, heldSales, holdCustomer, holdWithOtherShops, owesTooMuch, owingCount, ownersOtherShops, releaseCustomer } from "./holds";
import { getSettings } from "./planning";
import { buildShipment, sendShipment, shipSalesOrders, splitIntoShipments, transferOrder } from "./shipments";
import { getCart, placeOrder } from "./shop";
import { createStaffOrder } from "./staff-orders";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
// No road data in tests: straight-line times.
vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));

// Locked customers can't order and their goods can't ship; what's with a driver already carries on.

let db: DB;
let staff: string;
let cups: string;
let bowls: string;
let ann: string;
let bob: string;
let key = 0;
const DAY = "2026-12-08";

const customer = async (over: Partial<typeof customers.$inferInsert> = {}) => (await db.insert(customers).values({ name: `Shop ${++key}`, paymentTerms: "net14", ...over }).returning())[0];
const load = async (id: string) => (await db.select().from(customers).where(eq(customers.id, id)))[0];
const staffOrder = async (customerId: string) => {
  const so = await createStaffOrder(
    db,
    staff,
    { customerId, deliveryDate: DAY, recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0, lines: [{ productId: cups, qty: 1, unitPriceCents: 1000 }], method: "invoice", idempotencyKey: `s${++key}` },
    "2026-12-06",
  );
  await db.update(orders).set({ lat: -27.5 + key / 1000, lng: 153, geocodeStatus: "ok" }).where(eq(orders.id, so.deliveryOrderId!));
  return so;
};
const webOrder = async (id: string) => {
  await db.insert(cartItems).values({ customerId: id, productId: cups, qty: 2 }).onConflictDoNothing();
  return placeOrder(
    db,
    await load(id),
    staff,
    { idempotencyKey: `w${++key}`, method: "bank_transfer", deliveryDate: "", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null },
    await getSettings(db),
    true,
  );
};
const delivery = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, deliveryDays: [1, 2, 3, 4, 5, 6, 7], minOrderCents: 0, deliveryFeeCents: 0 }).onConflictDoNothing();
  await db.insert(depots).values({ name: "Depot", address: "1 Depot St", lat: -27.55, lng: 153.02 });
  [{ id: staff }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }, { id: bowls }] = await db
    .insert(products)
    .values([
      { sku: "CUP8", name: "Cup 8 oz", priceCents: 5000, stock: 1000 },
      { sku: "BOWL", name: "Bowl", priceCents: 300, stock: 5, unit: "packet", packSize: "10 packets / carton" },
    ])
    .returning({ id: products.id });
  [{ id: ann }, { id: bob }] = await db.insert(drivers).values([{ name: "Ann" }, { name: "Bob" }]).returning({ id: drivers.id });
}, 30000);

describe("a locked customer", () => {
  it("can't order online or have an order placed for them, until unlocked", async () => {
    const c = await customer();
    const r = await holdCustomer(db, c.id, "Owes $900", staff);
    expect(r).toEqual({ name: c.name, out: 0 });
    expect(await load(c.id)).toMatchObject({ heldReason: "Owes $900", heldBy: staff });
    await expect(webOrder(c.id)).rejects.toThrow("on hold");
    await expect(staffOrder(c.id)).rejects.toThrow("is locked");
    // The cart is kept, and no order was made.
    expect(await getCart(db, await load(c.id))).toHaveLength(1);
    expect(await db.select().from(salesOrders).where(eq(salesOrders.customerId, c.id))).toHaveLength(0);
    await releaseCustomer(db, c.id);
    expect((await webOrder(c.id)).status).toBe("confirmed");
  });

  it("keeps when it was first locked when the reason changes", async () => {
    const c = await customer();
    await holdCustomer(db, c.id, "a", staff);
    const first = (await load(c.id)).heldAt;
    await holdCustomer(db, c.id, "b", staff);
    expect(await load(c.id)).toMatchObject({ heldAt: first, heldReason: "b" });
  });

  it("can't change an order or have a back order sent", async () => {
    const c = await customer();
    const so = await staffOrder(c.id);
    const back = await staffOrder(c.id);
    await db.update(salesOrders).set({ status: "back_order" }).where(eq(salesOrders.id, back.id));
    await holdCustomer(db, c.id, null, staff);
    await expect(changeMyOrder(db, await load(c.id), staff, so.id, { lines: [], seen: "" }, await getSettings(db))).rejects.toThrow("on hold");
    await expect(deliverBackOrder(db, back.id, DAY, "2026-12-06", staff)).rejects.toThrow("is locked");
    expect((await db.select().from(salesOrders).where(eq(salesOrders.id, back.id)))[0].status).toBe("back_order");
  });

  it("is left off shipments while the other orders go", async () => {
    const [locked, fine] = [await customer(), await customer()];
    const [a, b] = [await staffOrder(locked.id), await staffOrder(fine.id)];
    await holdCustomer(db, locked.id, null, staff);
    expect((await heldSales(db, [a.id, b.id])).map((h) => h.number)).toEqual([a.number]);
    await expect(buildShipment(db, DAY, ann, [a.deliveryOrderId!])).rejects.toThrow(`${a.number} (${locked.name})`);
    await expect(splitIntoShipments(db, DAY, [ann, bob], [a.deliveryOrderId!, b.deliveryOrderId!])).rejects.toThrow("Account locked");
    const r = await shipSalesOrders(db, [a.id, b.id], ann);
    expect(r.made.map((m) => m.added)).toEqual([1]);
    expect(r.skipped).toEqual([{ number: a.number, reason: "the customer's account is locked" }]);
    expect((await delivery(a.deliveryOrderId!)).status).toBe("pending");
  });

  it("stops a shipment made before the lock from being sent; with a driver already, it carries on", async () => {
    await db.delete(plans);
    const c = await customer();
    const so = await staffOrder(c.id);
    const r = (await buildShipment(db, DAY, ann, [so.deliveryOrderId!]))!;
    await holdCustomer(db, c.id, null, staff);
    await expect(sendShipment(db, r.id)).rejects.toThrow("Account locked");
    expect((await db.select().from(routes).where(eq(routes.id, r.id)))[0].dispatchedAt).toBeNull();
    await releaseCustomer(db, c.id);
    await sendShipment(db, r.id);
    // Locked after it left: the office is told, and it can still be handed to another driver.
    expect((await holdCustomer(db, c.id, null, staff)).out).toBe(1);
    await assertShippable(db, [so.deliveryOrderId!]);
    const moved = await transferOrder(db, r.id, so.deliveryOrderId!, bob);
    expect(moved).toMatchObject({ driver: "Bob", sent: true });
    expect((await delivery(so.deliveryOrderId!)).status).toBe("dispatched");
    expect(await db.select().from(routeStops).where(eq(routeStops.orderId, so.deliveryOrderId!))).toHaveLength(1);
  });
});

describe("a locked customer's goods that haven't left", () => {
  it("can't be handed to a driver who is already out", async () => {
    await db.delete(plans);
    const [locked, fine] = [await customer(), await customer()];
    const [a, b] = [await staffOrder(locked.id), await staffOrder(fine.id)];
    const unsent = (await buildShipment(db, DAY, ann, [a.deliveryOrderId!]))!;
    const out = (await buildShipment(db, DAY, bob, [b.deliveryOrderId!]))!;
    await sendShipment(db, out.id);
    await holdCustomer(db, locked.id, null, staff);
    await expect(transferOrder(db, unsent.id, a.deliveryOrderId!, bob)).rejects.toThrow("Account locked");
    // Still where it was, and not on anyone's phone.
    expect((await db.select().from(routeStops).where(eq(routeStops.orderId, a.deliveryOrderId!))).map((s) => s.routeId)).toEqual([unsent.id]);
    expect((await delivery(a.deliveryOrderId!)).status).toBe("planned");
  });
});

describe("an owner with several shops", () => {
  it("can have every shop locked at once; one locked before keeps its own reason", async () => {
    const [one, two, three, stranger] = [await customer(), await customer(), await customer(), await customer()];
    const [owner] = await db.insert(users).values({ email: "boss@x.test", name: "Boss", role: "customer", passwordHash: "x", customerId: one.id }).returning();
    await db.insert(userShops).values([{ userId: owner.id, customerId: two.id }, { userId: owner.id, customerId: three.id }]);
    expect((await ownersOtherShops(db, two.id)).map((s) => s.id).sort()).toEqual([one.id, three.id].sort());
    expect(await ownersOtherShops(db, stranger.id)).toEqual([]);
    await holdCustomer(db, three.id, "Bounced cheque", staff);
    expect(await holdWithOtherShops(db, one.id, "Owes $900", staff)).toEqual({ name: one.name, out: 0, others: 1 });
    expect((await load(two.id)).heldReason).toBe("Owes $900");
    expect((await load(three.id)).heldReason).toBe("Bounced cheque");
    expect((await load(stranger.id)).heldAt).toBeNull();
  });
});

describe("owing too much", () => {
  it("is over the credit limit or past due, and not counted once locked", async () => {
    expect(owesTooMuch({ creditLimitCents: null, unpaidCents: 99999, overdueCents: 0 })).toBe(false);
    expect(owesTooMuch({ creditLimitCents: 1000, unpaidCents: 1000, overdueCents: 0 })).toBe(false);
    expect(owesTooMuch({ creditLimitCents: 1000, unpaidCents: 1001, overdueCents: 0 })).toBe(true);
    expect(owesTooMuch({ creditLimitCents: null, unpaidCents: 5, overdueCents: 5 })).toBe(true);
    // Every invoice so far falls due after this day.
    const today = "2026-12-10";
    const before = await owingCount(db, today);
    const over = await customer({ creditLimitCents: 1000 });
    await staffOrder(over.id); // $11.00 against a $10.00 limit
    const late = await customer();
    await db.update(salesOrders).set({ dueDate: "2026-12-09" }).where(eq(salesOrders.id, (await staffOrder(late.id)).id));
    await staffOrder((await customer({ creditLimitCents: 5000 })).id);
    expect(await owingCount(db, today)).toBe(before + 2);
    await holdCustomer(db, late.id, null, staff);
    expect(await owingCount(db, today)).toBe(before + 1);
  });
});

describe("customers' carts for the office", () => {
  it("shows what's in each cart at the customer's own prices, as their cart page does", async () => {
    await db.delete(cartItems);
    const [a, b] = [await customer(), await customer()];
    await db.insert(customerPrices).values({ customerId: a.id, productId: cups, priceCents: 4000 });
    await db.insert(cartItems).values([
      { customerId: a.id, productId: cups, qty: 3, updatedAt: new Date("2026-12-17T01:00:00Z") },
      { customerId: a.id, productId: bowls, qty: 2, byCarton: true },
      { customerId: b.id, productId: cups, qty: 1, updatedAt: new Date("2026-12-18T01:00:00Z") },
    ]);
    const carts = await customerCarts(db);
    expect(carts.map((c) => c.customer.id)).toEqual([b.id, a.id]); // last changed first
    const mine = carts[1];
    expect(mine.lines.map((l) => [l.sku, l.qty, l.units, l.lineCents, l.issue])).toEqual([
      ["BOWL", 2, 20, 6000, "short"],
      ["CUP8", 3, 3, 12000, null],
    ]);
    const own = await getCart(db, a);
    expect(mine.subtotalCents).toBe(own.reduce((t, l) => t + l.lineCents, 0));
    expect((await customerCarts(db, b.id)).map((c) => c.customer.id)).toEqual([b.id]);
  });
});
