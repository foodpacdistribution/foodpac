import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, depots, drivers, orders, plans, routes, routeStops, salesOrders, settings } from "./db/schema";
import { shipSalesOrders } from "./shipments";

let db: DB;
let sam: string;
const so = new Map<string, string>();

beforeAll(async () => {
  // No routing server in tests: road times fall back to straight-line estimates.
  vi.stubGlobal("fetch", async () => {
    throw new Error("offline");
  });
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  await db.insert(depots).values({ name: "Depot", lat: -27.47, lng: 153.02 });
  [{ id: sam }] = await db.insert(drivers).values({ name: "Sam" }).returning();
  const [c] = await db.insert(customers).values({ name: "Shop" }).returning();
  // [number, sales status, delivery day, located]
  const rows: [string, "confirmed" | "pending" | "cancelled", string, boolean][] = [
    ["S1", "confirmed", "2026-12-03", true],
    ["S2", "confirmed", "2026-12-03", true],
    ["S3", "confirmed", "2026-12-04", true],
    ["S4", "pending", "2026-12-03", true],
    ["S5", "confirmed", "2026-12-03", false],
    ["S6", "cancelled", "2026-12-03", true],
  ];
  for (const [n, status, date, located] of rows) {
    const [d] =
      status === "confirmed"
        ? await db.insert(orders).values({ orderNumber: n, deliveryDate: date, address: `${n} Test St`, ...(located ? { lat: -27.4, lng: 153.0, geocodeStatus: "ok" as const } : {}) }).returning()
        : [];
    const [s] = await db
      .insert(salesOrders)
      .values({ number: n, customerId: c.id, status, paymentMethod: "invoice", subtotalCents: 0, deliveryFeeCents: 0, gstCents: 0, totalCents: 0, deliveryDate: date, recipient: "x", address: `${n} Test St`, idempotencyKey: n, deliveryOrderId: d?.id ?? null })
      .returning();
    so.set(n, s.id);
  }
}, 30000);

describe("shipSalesOrders", () => {
  it("puts confirmed orders on the driver's shipment for each day and lists the rest with why", async () => {
    const r = await shipSalesOrders(db, ["S1", "S2", "S3", "S4", "S5", "S6"].map((n) => so.get(n)!), sam);
    expect(r.made.map((m) => [m.date, m.added])).toEqual([
      ["2026-12-03", 2],
      ["2026-12-04", 1],
    ]);
    expect(r.skipped).toEqual([
      { number: "S4", reason: "not confirmed yet" },
      { number: "S5", reason: "address not located yet: check it on Delivery Orders" },
      { number: "S6", reason: "cancelled" },
    ]);
    expect(await db.select().from(routes).where(eq(routes.driverId, sam))).toHaveLength(2);
  });

  it("leaves off what's already on a shipment, saying which one and its day", async () => {
    const [route] = await db.select({ number: routes.number }).from(routes).innerJoin(plans, eq(plans.id, routes.planId)).where(eq(plans.deliveryDate, "2026-12-03"));
    const r = await shipSalesOrders(db, [so.get("S1")!], sam);
    expect(r).toEqual({ made: [], skipped: [{ number: "S1", reason: "already on {shipment} ({date})", onShipment: { number: route.number, date: "2026-12-03" } }] });
  });

  it("ships an order marked as on a shipment that no shipment has", async () => {
    const [d] = await db.select({ id: orders.id }).from(orders).where(eq(orders.orderNumber, "S2"));
    await db.delete(routeStops).where(eq(routeStops.orderId, d.id));
    const r = await shipSalesOrders(db, [so.get("S2")!], sam);
    expect(r.skipped).toEqual([]);
    expect(r.made.map((m) => [m.date, m.added])).toEqual([["2026-12-03", 1]]);
    expect(await db.select({ orderId: routeStops.orderId }).from(routeStops).where(eq(routeStops.orderId, d.id))).toHaveLength(1);
  });

  it("says once when the driver can't take shipments", async () => {
    await db.update(drivers).set({ active: false }).where(eq(drivers.id, sam));
    await db.update(orders).set({ status: "pending", lat: -27.4, lng: 153.0 }).where(eq(orders.orderNumber, "S5"));
    await expect(shipSalesOrders(db, [so.get("S5")!], sam)).rejects.toThrow("Choose an active driver.");
  });
});
