import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, salesOrders, salesPayments, users } from "./db/schema";
import { editSummary, logOrder } from "./order-log";
import { orderHistory } from "./order-history";
import { salesFilters, salesOrder, salesWhere } from "./sales-list";

let db: DB;
const today = "2026-12-13";
const tz = "Australia/Brisbane";
let lucky: typeof customers.$inferSelect;
let staffId: string;

const order = (customerId: string, n: number, over: Partial<typeof salesOrders.$inferInsert> = {}) => ({
  number: `SO-${2000 + n}`,
  customerId,
  status: "confirmed" as const,
  paymentMethod: "invoice" as const,
  subtotalCents: 10_000,
  deliveryFeeCents: 0,
  gstCents: 1_000,
  totalCents: 11_000,
  deliveryDate: "2026-12-15",
  recipient: "Mei",
  address: "1 Main St",
  idempotencyKey: `h${n}`,
  ...over,
});

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  [lucky] = await db.insert(customers).values({ name: "Lucky Noodle Bar" }).returning();
  const [other] = await db.insert(customers).values({ name: "Golden Wok" }).returning();
  [{ id: staffId }] = await db.insert(users).values({ email: "office@example.com", name: "Olivia Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  await db.insert(salesOrders).values([
    // 8:30pm on 1 Dec in UTC is 2 Dec in Brisbane: placed on the 2nd, delivered on the 5th.
    order(lucky.id, 1, { createdAt: new Date("2026-12-01T20:30:00Z"), deliveryDate: "2026-12-05" }),
    order(lucky.id, 2, { createdAt: new Date("2026-12-10T01:00:00Z"), deliveryDate: "2026-12-12" }),
    order(other.id, 3, { createdAt: new Date("2026-12-02T01:00:00Z"), deliveryDate: "2026-12-02" }),
  ]);
}, 30000);

const numbers = async (sp: Record<string, string>) =>
  (
    await db
      .select({ n: salesOrders.number })
      .from(salesOrders)
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(salesWhere(salesFilters({ view: "all", ...sp }), today, tz))
      .orderBy(...salesOrder())
  ).map((r) => r.n);

describe("finding orders", () => {
  it("by the day they were placed, in the business's timezone, or by delivery day", async () => {
    expect(await numbers({ by: "placed", from: "2026-12-02", to: "2026-12-02" })).toEqual(["SO-2003", "SO-2001"]);
    expect(await numbers({ from: "2026-12-02", to: "2026-12-02" })).toEqual(["SO-2003"]);
  });

  it("by customer, and by customer code in the search", async () => {
    expect(await numbers({ customer: lucky.id })).toEqual(["SO-2002", "SO-2001"]);
    expect(await numbers({ q: lucky.code.toLowerCase() })).toEqual(["SO-2002", "SO-2001"]);
  });
});

describe("an order's history", () => {
  it("says what an edit changed", () => {
    const before = { deliveryDate: "2026-12-15", totalCents: 11_000, address: "1 Main St", lines: [{ sku: "A", name: "Bowl", qty: 2, unitPriceCents: 500 }, { sku: "B", name: "Lid", qty: 1, unitPriceCents: 100 }] };
    const after = { ...before, deliveryDate: "2026-12-16", totalCents: 12_100, lines: [{ sku: "A", name: "Bowl", qty: 3, unitPriceCents: 500 }, { sku: "C", name: "Cup", qty: 4, unitPriceCents: 25 }] };
    expect(editSummary(before, after)).toBe("Bowl 2 → 3 · + Cup × 4 · − Lid · delivery 2026-12-15 → 2026-12-16 · total $110.00 → $121.00");
    expect(editSummary(before, before)).toBeNull();
  });

  it("puts what staff did with what the order's records show, oldest first, with who", async () => {
    const [so] = await db.select().from(salesOrders).where(eq(salesOrders.number, "SO-2001"));
    // Emailed before the notes began: only the order's own record of it.
    await db.update(salesOrders).set({ invoicedAt: new Date("2026-12-01T20:31:00Z"), invoiceSentAt: new Date("2026-12-02T00:00:00Z"), invoiceSentTo: "mei@example.com" }).where(eq(salesOrders.id, so.id));
    await db.insert(salesPayments).values({ salesOrderId: so.id, paidOn: "2026-12-03", amountCents: 11_000, method: "bank_transfer", reference: "LUCKY", createdBy: staffId, createdAt: new Date("2026-12-03T02:00:00Z") });
    await logOrder(db, so.id, staffId, "day_moved", "2026-12-04 → 2026-12-05");
    const [fresh] = await db.select().from(salesOrders).where(eq(salesOrders.id, so.id));
    const h = await orderHistory(db, fresh);
    expect(h.map((e) => e.title)).toEqual(["Order entered", "Tax invoice {number} issued", "Invoice emailed", "Payment received {amount}", "Delivery day moved"]);
    expect(h[2].detail).toBe("mei@example.com");
    expect(h[3]).toMatchObject({ vars: { amount: "$110.00" }, detail: "bank transfer · paid 2026-12-03 · LUCKY", by: "Olivia Office" });
    expect(h[4]).toMatchObject({ detail: "2026-12-04 → 2026-12-05", by: "Olivia Office" });
  });

  it("shows a logged email instead of the order's own last-sent record", async () => {
    const [so] = await db.select().from(salesOrders).where(eq(salesOrders.number, "SO-2002"));
    await db.update(salesOrders).set({ invoiceSentAt: new Date(), invoiceSentTo: "mei@example.com" }).where(eq(salesOrders.id, so.id));
    await logOrder(db, so.id, staffId, "invoice_emailed", "mei@example.com");
    const [fresh] = await db.select().from(salesOrders).where(eq(salesOrders.id, so.id));
    expect((await orderHistory(db, fresh)).filter((e) => e.title === "Invoice emailed")).toHaveLength(1);
  });
});
