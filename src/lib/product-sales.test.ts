import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customerReturnItems, customerReturns, customers, inventoryMovements, products, salesOrderItems, salesOrders } from "./db/schema";
import { buyersOf, inCartons, inUnitsOf, plainQty, productSales, productsSold, salesOverTime } from "./product-sales";

vi.mock("server-only", () => ({}));

// How much of a product was sold between two dates, in the unit it's sold by today.

let db: DB;
let bowl: string; // sold by the packet now, 10 to a carton; used to be sold by the carton
let cup: string; // sold by the carton
let idle: string; // never sold
let gone: string; // deleted after it was sold
let ann: string;
let bob: string;
let n = 0;
const TZ = "Australia/Brisbane";
const DEC = ["2026-12-01", "2026-12-31"] as const;

type Line = { product: string; qty: number; cents: number; unit?: string; packSize?: string };
const sale = async (customerId: string, day: string, lines: Line[], over: Partial<typeof salesOrders.$inferInsert> = {}) => {
  const [so] = await db
    .insert(salesOrders)
    .values({ number: `SO-${++n}`, customerId, status: "confirmed", paymentMethod: "invoice", subtotalCents: 0, deliveryFeeCents: 0, gstCents: 0, totalCents: 0, deliveryDate: day, invoiceDate: day, recipient: "Mei", address: "1 Main St", idempotencyKey: `k${n}`, invoiceStatus: "final", invoicedAt: new Date(), ...over })
    .returning();
  const items = await db
    .insert(salesOrderItems)
    .values(lines.map((l) => ({ salesOrderId: so.id, productId: l.product, sku: "X", name: "Old name", packSize: l.packSize ?? "10 packets / carton", unit: l.unit ?? "packet", unitPriceCents: Math.round(l.cents / l.qty), qty: l.qty, gst: true, lineCents: l.cents })))
    .returning();
  return { so, items };
};

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  [{ id: bowl }, { id: cup }, { id: idle }, { id: gone }] = await db
    .insert(products)
    .values([
      { sku: "BOWL", name: "Paper bowl 纸碗", priceCents: 300, unit: "packet", packSize: "10 packets / carton", barcode: "930001" },
      { sku: "CUP", name: "Paper cup", priceCents: 5000, unit: "carton", packSize: "20 sleeves / carton" },
      { sku: "IDLE", name: "Paper plate", priceCents: 100 },
      { sku: "GONE", name: "Old straw", priceCents: 100 },
    ])
    .returning({ id: products.id });
  [{ id: ann }, { id: bob }] = await db.insert(customers).values([{ name: "Ann's" }, { name: "Bob's" }]).returning({ id: customers.id });

  await sale(ann, "2026-11-30", [{ product: bowl, qty: 50, cents: 15000 }]); // the day before
  const first = await sale(ann, "2026-12-01", [{ product: bowl, qty: 7, cents: 2100 }, { product: cup, qty: 2, cents: 10000, unit: "carton", packSize: "20 sleeves / carton" }]);
  await sale(bob, "2026-12-31", [{ product: bowl, qty: 3, cents: 8000, unit: "carton" }]); // when it was sold by the carton: 30 packets
  await sale(bob, "2026-12-15", [{ product: bowl, qty: 1, cents: 300 }, { product: bowl, qty: 2, cents: 600 }]);
  await sale(bob, "2026-12-15", [{ product: cup, qty: 5, cents: 1250, unit: "sleeve", packSize: "20 sleeves / carton" }]); // a quarter of a carton
  await sale(bob, "2026-12-16", [{ product: gone, qty: 4, cents: 400 }]);
  await sale(ann, "2026-12-10", [{ product: bowl, qty: 100, cents: 30000 }], { status: "cancelled" });
  await sale(ann, "2026-12-10", [{ product: bowl, qty: 100, cents: 30000 }], { status: "pending", invoiceStatus: "proforma" });
  await sale(ann, "2027-01-01", [{ product: bowl, qty: 100, cents: 30000 }]); // the day after
  await db.delete(products).where(eq(products.id, gone));

  for (const [status, qty] of [["completed", 2], ["requested", null]] as const) {
    const [r] = await db.insert(customerReturns).values({ returnNumber: `CR-${status}`, salesOrderId: first.so.id, customerId: ann, status, reason: "damaged", resolution: "credit", subtotal: 0, gst: 0, total: 0 } as unknown as typeof customerReturns.$inferInsert).returning();
    await db.insert(customerReturnItems).values({ customerReturnId: r.id, salesOrderItemId: first.items[0].id, productId: bowl, sku: "BOWL", name: "Bowl", unit: "packet", qty: 3, unitPrice: 3, gst: true, lineTotal: 9, receivedQty: qty } as unknown as typeof customerReturnItems.$inferInsert);
  }
}, 30000);

describe("units", () => {
  it("turns a line into the unit the product is sold by now", () => {
    const pack = { unit: "packet", packSize: "10 packets / carton" };
    const carton = { unit: "carton", packSize: "10 packets / carton" };
    expect(inUnitsOf({ ...pack, qty: 7 }, pack)).toBe(7);
    expect(inUnitsOf({ ...carton, qty: 3 }, pack)).toBe(30);
    expect(inUnitsOf({ ...pack, qty: 5 }, carton)).toBe(0.5);
    // The carton size on the line wins: that's what was in it then.
    expect(inUnitsOf({ unit: "carton", packSize: "12 packets / carton", qty: 1 }, pack)).toBe(12);
    expect(inCartons(37, pack)).toBe("3 ctn + 7 pk");
    expect(inCartons(7, pack)).toBeNull();
    expect(inCartons(37, carton)).toBeNull();
    expect(plainQty(1234.567)).toBe("1,234.57");
  });
});

describe("one product's sales", () => {
  it("adds up both end days, in today's unit, without cancelled, unconfirmed or other days' orders", async () => {
    const s = (await productSales(db, bowl, ...DEC, TZ))!;
    expect(s).toMatchObject({ qty: 40, cents: 11000, invoices: 3, customers: 2, previous: { qty: 50, cents: 15000, invoices: 1 }, returnedQty: 2, oldSystem: { qty: 0, invoices: 0 } });
    expect(s.lines.map((l) => l.day)).toEqual(["2026-12-31", "2026-12-15", "2026-12-15", "2026-12-01"]);
    expect(buyersOf(s.lines)).toMatchObject([
      { name: "Bob's", qty: 33, cents: 8900, invoices: 2, last: "2026-12-31" },
      { name: "Ann's", qty: 7, cents: 2100, invoices: 1, last: "2026-12-01" },
    ]);
    expect((await productSales(db, cup, ...DEC, TZ))!.qty).toBe(2.25);
    expect(await productSales(db, idle, ...DEC, TZ)).toMatchObject({ qty: 0, lines: [] });
    expect(await productSales(db, ann, ...DEC, TZ)).toBeNull();
  });

  it("says what went out on the old system's invoices, in today's unit", async () => {
    const move = (at: string, over: Partial<typeof inventoryMovements.$inferInsert>) =>
      db.insert(inventoryMovements).values({ productId: bowl, sku: "BOWL", productName: "Bowl", movementType: "shipped", qty: 0, balanceAfter: 0, createdAt: new Date(at), ...over } as typeof inventoryMovements.$inferInsert);
    await move("2026-12-02T00:00:00Z", { qty: -4, referenceNumber: "INV002267" }); // cartons, then
    await move("2026-12-03T00:00:00Z", { movementType: "count", note: "Counted in packet from now (was cartons)" });
    await move("2026-12-04T00:00:00Z", { qty: -5, referenceNumber: "INV002268" });
    await move("2026-12-04T00:00:00Z", { qty: -1, referenceNumber: "INV002268" });
    await move("2026-11-30T13:00:00Z", { qty: -9, referenceNumber: "INV002200" }); // 11 pm on 30 November
    const s = (await productSales(db, bowl, ...DEC, TZ))!;
    expect(s.oldSystem).toEqual({ qty: 46, invoices: 2 });
    expect(s.qty).toBe(40); // not added in
  });
});

describe("every product's sales", () => {
  it("lists what sold, biggest value first, deleted products too; it agrees with each product's own page", async () => {
    const all = await productsSold(db, ...DEC, TZ);
    expect(all.map((p) => [p.sku, p.qty, p.cents, p.invoices, p.customers])).toEqual([
      ["CUP", 2.25, 11250, 2, 2],
      ["BOWL", 40, 11000, 3, 2],
      ["X", 4, 400, 1, 1],
    ]);
    expect(all[1].name).toBe("Paper bowl 纸碗"); // as it's called now
    expect(all[2].productId).toBeNull();
  });

  it("finds products by name, code or barcode, with 0 for one that didn't sell", async () => {
    const find = async (q: string) => (await productsSold(db, ...DEC, TZ, q)).map((p) => [p.sku, p.qty]);
    expect(await find("paper")).toEqual([["CUP", 2.25], ["BOWL", 40], ["IDLE", 0]]);
    expect(await find("bowl 纸")).toEqual([["BOWL", 40]]);
    expect(await find("930001")).toEqual([["BOWL", 40]]);
    expect(await find("idle")).toEqual([["IDLE", 0]]);
    expect(await find("100%")).toEqual([]);
  });
});

describe("the chart", () => {
  const line = (day: string, qty: number) => ({ day, qty, cents: 0, orderId: day, invoice: "", customerId: "", customerCode: "", customer: "" });
  it("shows days, then weeks, then months as the period gets longer, with nothing lost", () => {
    const days = salesOverTime([line("2026-12-31", 4)], ...DEC);
    expect([days.by, days.buckets.length, days.buckets.at(-1)!.qty]).toEqual(["day", 31, 4]);

    const weeks = salesOverTime([line("2026-11-04", 1), line("2026-11-08", 2), line("2026-11-09", 4)], "2026-11-04", "2026-12-31"); // from a Wednesday
    expect(weeks.by).toBe("week");
    expect(weeks.buckets.slice(0, 2)).toEqual([{ from: "2026-11-04", to: "2026-11-08", qty: 3, invoices: 2 }, { from: "2026-11-09", to: "2026-11-15", qty: 4, invoices: 1 }]);
    expect(weeks.buckets.at(-1)!.to).toBe("2026-12-31");

    const months = salesOverTime([line("2026-01-31", 1), line("2026-12-19", 2)], "2026-01-01", "2026-12-19");
    expect([months.by, months.buckets.length]).toEqual(["month", 12]);
    expect(months.buckets[1]).toEqual({ from: "2026-02-01", to: "2026-02-28", qty: 0, invoices: 0 });
    expect(months.buckets.at(-1)).toEqual({ from: "2026-12-01", to: "2026-12-19", qty: 2, invoices: 1 });
  });
});
