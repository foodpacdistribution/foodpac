import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, depots, drivers, orders, plans, routes, routeStops, settings, users } from "./db/schema";
import { stampDayHours } from "./geo/shop-google";
import { applyManualEdit, optimisePlan, setPlanDispatched } from "./planning";
import { buildShipment } from "./shipments";

// Shops that close early are reached before they close; a shop shut that day isn't sent out.

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./db", async (orig) => ({ ...(await orig<typeof import("./db")>()), getDb: async () => state.db }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ after: () => {} }));

const DATE = "2026-12-22"; // a Tuesday
const h = (hh: number, mm = 0) => hh * 60 + mm;
const everyDay = (open: number, close: number, except: number[] = []) => [1, 2, 3, 4, 5, 6, 7].filter((d) => !except.includes(d)).map((day) => ({ day, open, close }));

let db: DB;
let driverId: string;
let staffId: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  // Offline: no Google, and road times fall back to straight-line estimates.
  vi.stubGlobal("fetch", async () => {
    throw new Error("offline");
  });
  vi.stubEnv("GOOGLE_MAPS_API_KEY", "");
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  state.db = db;
  await db.insert(settings).values({ id: 1, defaultStartMin: h(8), closeBufferMin: 30, returnToDepot: false }).onConflictDoNothing();
  await db.insert(depots).values({ name: "Depot", lat: -27.47, lng: 153.02 });
  const [d] = await db.insert(drivers).values({ name: "Sam", shiftStartMin: h(8) }).returning();
  driverId = d.id;
  const [u] = await db.insert(users).values({ email: "office@example.com", name: "Office", passwordHash: "x", role: "dispatcher" }).returning();
  staffId = u.id;

  // Near the depot and open all day, versus far away and shut at 9:00 (so the last delivery there is 8:30).
  const shops = [
    { key: "near", name: "Corner Grocer", lat: -27.475, lng: 153.025, hoursSource: "manual" as const, hours: everyDay(h(6), h(20)) },
    { key: "near2", name: "Noodle Bar", lat: -27.476, lng: 153.026, hoursSource: "off" as const, hours: null },
    { key: "early", name: "Early Bird Cafe", lat: -27.55, lng: 153.1, hoursSource: "manual" as const, hours: everyDay(h(6), h(9)) },
    { key: "shut", name: "Closed Tuesdays Sushi", lat: -27.48, lng: 153.03, hoursSource: "manual" as const, hours: everyDay(h(10), h(21), [2]) },
  ];
  for (const s of shops) {
    const [c] = await db
      .insert(customers)
      .values({ name: s.name, address: `${s.name} St`, lat: s.lat, lng: s.lng, geocodeStatus: "ok", geocodedAddress: `${s.name} St`, hoursSource: s.hoursSource, hours: s.hours })
      .returning();
    const [o] = await db
      .insert(orders)
      .values({ orderNumber: `SO-${s.key}`, deliveryDate: DATE, customerName: s.name, address: `${s.name} St`, lat: s.lat, lng: s.lng, geocodeStatus: "ok", customerId: c.id })
      .returning();
    ids[s.key] = o.id;
    ids[`c:${s.key}`] = c.id;
  }
});

const input = () => ({ date: DATE, driverIds: [driverId], startMin: h(8), defaultServiceMin: 10, objective: "time" as const, trafficFactor: 1, returnToDepot: false });

async function dayStops() {
  return db
    .select({ orderId: routeStops.orderId, etaS: routeStops.etaS, lateS: routeStops.lateS })
    .from(routeStops)
    .innerJoin(routes, eq(routes.id, routeStops.routeId))
    .innerJoin(plans, eq(plans.id, routes.planId))
    .where(eq(plans.deliveryDate, DATE))
    .orderBy(asc(routeStops.seq));
}

describe("shop hours in the route planner", () => {
  it("copies each shop's hours that day onto its order", async () => {
    await stampDayHours(db, DATE);
    const rows = await db.select().from(orders).where(eq(orders.deliveryDate, DATE));
    const by = (k: string) => rows.find((r) => r.id === ids[k])!;
    expect(by("early")).toMatchObject({ shopOpenMin: h(6), shopCloseMin: h(9), shopClosed: false });
    expect(by("shut")).toMatchObject({ shopOpenMin: null, shopCloseMin: null, shopClosed: true });
    expect(by("near2")).toMatchObject({ shopOpenMin: null, shopCloseMin: null, shopClosed: false });
    // Customers never see these: the order's own window stays empty.
    expect(by("early").windowEndMin).toBeNull();
  });

  it("reaches the early closer first, half an hour before it shuts, and holds back the shop closed that day", async () => {
    const r = await optimisePlan(input(), staffId);
    expect(r.hours).toMatchObject({ checked: 0, problem: null });
    const stops = await dayStops();
    expect(stops[0].orderId).toBe(ids.early);
    expect(stops[0].etaS).toBeLessThanOrEqual(h(8, 30) * 60);
    expect(stops.every((s) => s.lateS === 0)).toBe(true);
    expect(stops.map((s) => s.orderId)).not.toContain(ids.shut);
    const [plan] = await db.select().from(plans).where(eq(plans.deliveryDate, DATE));
    expect(plan.unassigned).toContainEqual({ orderId: ids.shut, reason: "shop_closed" });
  });

  it("lets the dispatcher put the closed shop on by hand, and keeps saying why when it's off", async () => {
    const stops = await dayStops();
    const seq = stops.map((s) => s.orderId);
    await applyManualEdit(DATE, [{ driverId, orderIds: [...seq, ids.shut] }], staffId);
    expect((await dayStops()).map((s) => s.orderId)).toContain(ids.shut);
    await applyManualEdit(DATE, [{ driverId, orderIds: seq }], staffId);
    const [plan] = await db.select().from(plans).where(eq(plans.deliveryDate, DATE));
    expect(plan.unassigned).toContainEqual({ orderId: ids.shut, reason: "shop_closed" });
  });

  it("routes a closed shop when a window was arranged on the order", async () => {
    await db.update(orders).set({ windowStartMin: h(8), windowEndMin: h(11) }).where(eq(orders.id, ids.shut));
    await optimisePlan(input(), staffId);
    expect((await dayStops()).map((s) => s.orderId)).toContain(ids.shut);
    await db.update(orders).set({ windowStartMin: null, windowEndMin: null }).where(eq(orders.id, ids.shut));
  });

  // With the traffic buffer the van gets there a minute or two after 8:30: it can't be on time,
  // so it goes first, where it's least late, not to the end of the day when the shop is shut.
  it("puts the early closer first on a single driver's shipment, even when it can't quite be on time", async () => {
    // Off the plan, back to pending, then shipped as one driver's route.
    await db.delete(plans).where(eq(plans.deliveryDate, DATE));
    await db.update(orders).set({ status: "pending", driverId: null }).where(eq(orders.deliveryDate, DATE));
    await buildShipment(db, DATE, driverId, [ids.near, ids.near2, ids.early]);
    const stops = await dayStops();
    expect(stops[0].orderId).toBe(ids.early);
    expect(stops[0].lateS).toBeLessThan(5 * 60);
    expect(stops.slice(1).every((x) => x.lateS === 0)).toBe(true);
  });

  it("takes new hours from the shop on the next plan", async () => {
    await db.update(customers).set({ hoursSource: "off" }).where(eq(customers.id, ids["c:early"]));
    await stampDayHours(db, DATE);
    const [o] = await db.select().from(orders).where(eq(orders.id, ids.early));
    expect(o).toMatchObject({ shopOpenMin: null, shopCloseMin: null, shopClosed: false });
  });
});

describe("a locked customer in the route planner", () => {
  const lock = (key: string, heldAt: Date | null) => db.update(customers).set({ heldAt }).where(eq(customers.id, ids[`c:${key}`]));
  const reset = async () => {
    await db.delete(plans).where(eq(plans.deliveryDate, DATE));
    await db.update(orders).set({ status: "pending", driverId: null }).where(eq(orders.deliveryDate, DATE));
  };

  it("is left off the plan, saying why, and can't be put on by hand", async () => {
    await reset();
    await lock("near", new Date());
    await optimisePlan(input(), staffId);
    const seq = (await dayStops()).map((s) => s.orderId);
    expect(seq).toContain(ids.near2);
    expect(seq).not.toContain(ids.near);
    const [plan] = await db.select().from(plans).where(eq(plans.deliveryDate, DATE));
    expect(plan.unassigned).toContainEqual({ orderId: ids.near, reason: "account_locked" });
    await expect(applyManualEdit(DATE, [{ driverId, orderIds: [...seq, ids.near] }], staffId)).rejects.toThrow("Account locked");
    await lock("near", null);
  });

  it("stops the day being sent when locked after planning", async () => {
    await reset();
    await optimisePlan(input(), staffId);
    expect((await dayStops()).map((s) => s.orderId)).toContain(ids.near);
    await lock("near", new Date());
    await expect(setPlanDispatched(DATE, true)).rejects.toThrow("Account locked");
    expect((await db.select().from(orders).where(eq(orders.id, ids.near)))[0].status).not.toBe("dispatched");
    await lock("near", null);
    await setPlanDispatched(DATE, true);
    expect((await db.select().from(orders).where(eq(orders.id, ids.near)))[0].status).toBe("dispatched");
  });
});
