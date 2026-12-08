import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { type DB, schema } from "@/lib/db";
import { customers, salesOrders } from "@/lib/db/schema";
import { invoicesByDay, invoiceTotals } from "./invoice-list";

// The Sales Report's "Invoices per day": each day's figures are the Invoices page's for that day.

const TZ = "Australia/Brisbane";
let db: DB;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  const [c] = await db.insert(customers).values({ name: "Noodle Boss" }).returning();
  let n = 0;
  const so = (o: { total: number; gst: number; invoiceDate?: string; createdAt?: Date; final?: boolean; cancelled?: boolean; paid?: boolean }) => ({
    number: `SO-${++n}`,
    customerId: c.id,
    paymentMethod: "invoice" as const,
    status: o.cancelled ? ("cancelled" as const) : ("confirmed" as const),
    invoiceStatus: o.final === false ? ("proforma" as const) : ("final" as const),
    paymentStatus: o.paid ? ("paid" as const) : ("unpaid" as const),
    subtotalCents: o.total - o.gst,
    deliveryFeeCents: 0,
    gstCents: o.gst,
    totalCents: o.total,
    deliveryDate: "2026-12-08",
    recipient: "Mei",
    address: "1 Main St",
    idempotencyKey: `k${n}`,
    invoiceDate: o.invoiceDate,
    createdAt: o.createdAt,
  });
  await db.insert(salesOrders).values([
    so({ total: 11000, gst: 1000, invoiceDate: "2026-12-07" }),
    so({ total: 5500, gst: 500, invoiceDate: "2026-12-07", paid: true }),
    // No invoice date: the day it was ordered in Brisbane (7:30am on the 8th, still the 7th in UTC).
    so({ total: 2200, gst: 200, createdAt: new Date("2026-12-07T21:30:00Z") }),
    // Not counted: cancelled, and not a tax invoice yet.
    so({ total: 9900, gst: 900, invoiceDate: "2026-12-08", cancelled: true }),
    so({ total: 7700, gst: 700, invoiceDate: "2026-12-08", final: false }),
  ]);
}, 30000);

describe("invoices per day", () => {
  it("adds up each day's tax invoices", async () => {
    expect(await invoicesByDay(db, "2026-12-06", "2026-12-09", TZ)).toEqual([
      { day: "2026-12-07", count: 2, exGstCents: 15000, gstCents: 1500, totalCents: 16500, owingCents: 11000 },
      { day: "2026-12-08", count: 1, exGstCents: 2000, gstCents: 200, totalCents: 2200, owingCents: 2200 },
    ]);
  });

  it("matches the Invoices page for every day", async () => {
    for (const d of await invoicesByDay(db, "2026-12-01", "2026-12-31", TZ)) {
      const page = await invoiceTotals(db, { q: "", from: d.day, to: d.day, status: "all" }, TZ);
      expect({ count: d.count, totalCents: d.totalCents, owingCents: d.owingCents }).toEqual({ count: page.count, totalCents: page.totalCents, owingCents: page.owingCents });
    }
  });
});
