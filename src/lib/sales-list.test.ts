import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, salesOrders } from "./db/schema";
import { salesFilters, salesOrder, salesTotals, salesWhere } from "./sales-list";

let db: DB;
const today = "2026-11-30";

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  const [c] = await db.insert(customers).values({ name: "Lucky Noodle Bar" }).returning();
  await db.insert(salesOrders).values(
    Array.from({ length: 450 }, (_, i) => ({
      number: `SO-${1000 + i}`,
      customerId: c.id,
      status: i < 10 ? ("cancelled" as const) : ("confirmed" as const),
      paymentStatus: i % 2 ? ("paid" as const) : ("unpaid" as const),
      paymentMethod: "invoice" as const,
      subtotalCents: 10_000_000,
      deliveryFeeCents: 0,
      gstCents: 0,
      totalCents: 10_000_000,
      deliveryDate: today,
      recipient: "Mei",
      address: "1 Main St",
      idempotencyKey: `k${i}`,
    })),
  );
}, 30000);

describe("the sales orders list", () => {
  it("totals everything that matches, however many pages, even past 32 bits", async () => {
    expect(await salesTotals(db, salesFilters({ view: "all" }), today)).toEqual({ orders: 450, totalCents: 4_400_000_000, toPick: 440, unpaid: 220 });
    expect((await salesTotals(db, salesFilters({ view: "cancelled" }), today)).orders).toBe(10);
  });

  it("pages don't overlap or miss an order", async () => {
    const f = salesFilters({ view: "all" });
    const numbers: string[] = [];
    for (const offset of [0, 200, 400])
      numbers.push(
        ...(await db.select({ n: salesOrders.number }).from(salesOrders).innerJoin(customers, eq(customers.id, salesOrders.customerId)).where(salesWhere(f, today)).orderBy(...salesOrder()).limit(200).offset(offset)).map((r) => r.n),
      );
    expect(new Set(numbers).size).toBe(450);
  });

  it("ignores anything unexpected in the address", () => {
    expect(salesFilters({ view: "nope", q: ["a", "b"], from: "30/11/2026", to: "2026-11-30" })).toEqual({ view: "open", q: "", from: undefined, to: "2026-11-30", by: "delivery", customer: undefined });
    expect(salesFilters({ by: "placed", customer: "not-an-id" })).toMatchObject({ by: "placed", customer: undefined });
  });
});
