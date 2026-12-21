import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, enquiries, orders, salesOrders } from "./db/schema";
import { officeTodo } from "./office-todo";
import { type SalesFilters, salesFilters, salesTotals } from "./sales-list";

let db: DB;
const today = "2026-11-30";

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
}, 30000);

describe("what's waiting on the office", () => {
  it("is nothing on an empty system", async () => {
    expect(await officeTodo(db, today)).toEqual({ approvals: 0, enquiries: 0, priceMatches: 0, toConfirm: 0, backReady: 0, toEmail: 0, overdue: 0, overdueCents: 0, toXero: 0, stockToMatch: 0 });
  });

  it("counts each kind, the same as the list it links to", async () => {
    const [c] = await db.insert(customers).values([{ name: "Shop" }, { name: "Waiting", approved: false }, { name: "Turned off", approved: false, active: false }]).returning();
    await db.insert(enquiries).values({ name: "A", email: "a@x.test", message: "Hi" });
    const delivery = async (status: "delivered" | "pending") => (await db.insert(orders).values({ orderNumber: `D${Math.random()}`, deliveryDate: today, customerName: "Shop", address: "1 Main St", status }).returning({ id: orders.id }))[0].id;
    let n = 0;
    const order = (over: Partial<typeof salesOrders.$inferInsert>) =>
      db.insert(salesOrders).values({ number: `SO-${++n}`, customerId: c.id, status: "confirmed", paymentMethod: "invoice", subtotalCents: 1000, deliveryFeeCents: 0, gstCents: 100, totalCents: 1100, deliveryDate: today, recipient: "M", address: "1 Main St", idempotencyKey: `k${n}`, ...over });
    await order({ invoiceStatus: "final", invoicedAt: new Date(), invoiceSentAt: new Date(), deliveryOrderId: await delivery("delivered") }); // delivered, emailed
    await order({ invoiceStatus: "final", invoicedAt: new Date(), invoiceSentAt: new Date(), xeroExportedAt: new Date(), deliveryOrderId: await delivery("pending") }); // not delivered yet
    await order({ invoiceStatus: "final", invoicedAt: new Date(), dueDate: "2026-11-29", paidCents: 400 }); // to email, overdue by $7, to Xero
    await order({ invoiceStatus: "final", invoicedAt: new Date(), invoiceSentAt: new Date(), dueDate: today, xeroExportedAt: new Date() }); // due today: not overdue
    await order({ invoiceStatus: "final", invoicedAt: new Date(), paymentStatus: "paid", dueDate: "2026-11-01", xeroExportedAt: new Date() });
    await order({ invoiceStatus: "final", invoicedAt: new Date(), status: "cancelled", dueDate: "2026-11-01" });
    await order({ status: "pending", paymentMethod: "card" });
    const todo = await officeTodo(db, today);
    expect(todo).toEqual({ approvals: 1, enquiries: 1, priceMatches: 0, toConfirm: 1, backReady: 0, toEmail: 1, overdue: 1, overdueCents: 700, toXero: 2, stockToMatch: 0 });
    const listed = async (view: SalesFilters["view"]) => (await salesTotals(db, salesFilters({ view }), today)).orders;
    expect([await listed("email"), await listed("overdue")]).toEqual([todo.toEmail, todo.overdue]);
    expect(await db.select().from(orders).where(eq(orders.status, "delivered"))).toHaveLength(1);
  });
});
