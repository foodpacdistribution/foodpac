import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "../db";
import { inventoryMovements, products, purchaseOrderItems, purchaseOrders, suppliers } from "../db/schema";
import { reorderSuggestions } from "./reorder";

vi.mock("server-only", () => ({}));

// What to buy, from how fast products have sold, what's on hand and what's already on order.

let db: DB;
const ids: Record<string, string> = {};
const now = new Date("2026-11-27T00:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  const ps = await db
    .insert(products)
    .values([
      // Sells 20 a week, 50 left: 2.5 weeks.
      { sku: "BOWL", name: "Bowl", priceCents: 513, costCents: 385, packSize: "20 packets / carton", unit: "packet", stock: 50 },
      // Sells 10 a week, 10 left, but 40 on the way.
      { sku: "CUP", name: "Cup", priceCents: 300, packSize: "", unit: "sleeve", stock: 10 },
      // Only sold long ago.
      { sku: "OLD", name: "Old line", priceCents: 100, packSize: "", unit: "each", stock: 0 },
      { sku: "IDLE", name: "Never sold", priceCents: 100, packSize: "", unit: "each", stock: 5 },
    ])
    .returning();
  for (const p of ps) ids[p.sku] = p.id;
  const sale = (sku: string, qty: number, at: Date, type: "shipped" | "sale_reserved" | "sale_released" = "shipped") => ({
    productId: ids[sku],
    sku,
    productName: sku,
    movementType: type,
    qty,
    balanceAfter: 0,
    createdAt: at,
  });
  await db.insert(inventoryMovements).values([
    sale("BOWL", -100, daysAgo(40)),
    sale("BOWL", -70, daysAgo(10), "sale_reserved"),
    // A cancelled order gives 10 back.
    sale("BOWL", 10, daysAgo(9), "sale_released"),
    sale("CUP", -80, daysAgo(20)),
    sale("OLD", -500, daysAgo(100)),
  ]);
  const [acme] = await db.insert(suppliers).values({ name: "Acme Packaging" }).returning();
  const [old] = await db.insert(purchaseOrders).values({ poNumber: "PO-1", supplierId: acme.id, status: "received", orderDate: "2026-10-01" }).returning();
  const [open] = await db.insert(purchaseOrders).values({ poNumber: "PO-2", supplierId: acme.id, status: "sent", orderDate: "2026-11-20" }).returning();
  await db.insert(purchaseOrderItems).values([
    { purchaseOrderId: old.id, productId: ids.BOWL, sku: "BOWL", name: "Bowl", unit: "packet", orderedQty: 200, receivedQty: 200, unitCost: 3.7, gst: true, lineTotal: 740 },
    { purchaseOrderId: open.id, productId: ids.CUP, sku: "CUP", name: "Cup", unit: "sleeve", orderedQty: 40, unitCost: 2, gst: true, lineTotal: 80 },
  ]);
}, 30000);

describe("reorderSuggestions", () => {
  it("orders what the coming weeks need, in whole cartons, from the supplier last bought from", async () => {
    const lines = await reorderSuggestions(db, { today: "2026-11-27", lookbackWeeks: 8, coverWeeks: 4, now });
    const bowl = lines.find((l) => l.sku === "BOWL")!;
    // 160 sold in 8 weeks = 20 a week; 4 weeks = 80, less 50 on hand = 30, up to whole cartons = 40.
    expect(bowl).toMatchObject({ sold: 160, perWeek: 20, weeksLeft: 2.5, suggest: 40, perCarton: 20, supplierName: "Acme Packaging", unitCost: 3.7 });
  });

  it("counts what's already on order, and leaves out old sales and products that don't sell", async () => {
    const lines = await reorderSuggestions(db, { today: "2026-11-27", lookbackWeeks: 8, coverWeeks: 4, now });
    // 10 a week: 40 needed, 10 on hand and 40 coming.
    expect(lines.find((l) => l.sku === "CUP")).toMatchObject({ onOrder: 40, suggest: 0, unitCost: 2 });
    expect(lines.some((l) => l.sku === "OLD" || l.sku === "IDLE")).toBe(false);
  });

  it("covers more weeks when asked", async () => {
    const lines = await reorderSuggestions(db, { today: "2026-11-27", lookbackWeeks: 8, coverWeeks: 8, now });
    // 8 weeks = 160, less 50 = 110, up to cartons = 120.
    expect(lines.find((l) => l.sku === "BOWL")!.suggest).toBe(120);
  });
});
