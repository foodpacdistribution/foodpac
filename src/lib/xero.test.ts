import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, products, salesOrders, settings, users } from "./db/schema";
import { cancelOrder } from "./shop";
import { createStaffOrder, updateStaffOrder } from "./staff-orders";
import { exportToXero, markInXero, undoXeroBatch, xeroBatchCsv, xeroBatches, xeroFixed, xeroToFix, xeroWaiting } from "./xero";
import { XERO_HEADERS, xeroBlocker, xeroCsv } from "./xero-csv";

const TZ = "Australia/Brisbane";
let db: DB;
let cust: string;
let staff: string;
let cups: string;
let rice: string;
let key = 0;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  [{ id: staff }] = await db.insert(users).values({ email: "o@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cust }] = await db.insert(customers).values({ name: '幸運麵館 "Lucky", Noodle', email: "a@lucky.test", paymentTerms: "net14" }).returning({ id: customers.id });
  [{ id: cups }, { id: rice }] = await db
    .insert(products)
    .values([{ sku: "CUP", name: "Cup", priceCents: 100, stock: 10000 }, { sku: "RICE", name: "Rice", priceCents: 100, stock: 10000, gst: false }])
    .returning({ id: products.id });
}, 30000);
beforeEach(async () => {
  await db.delete(salesOrders);
});

const base = { deliveryDate: "2026-11-12", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0 };
const place = async (lines = [{ productId: cups, qty: 1, unitPriceCents: 1000 }], deliveryFeeCents = 0) =>
  (await createStaffOrder(db, staff, { ...base, deliveryFeeCents, customerId: cust, lines, method: "invoice", idempotencyKey: `k${++key}` }, "2026-11-10")).id;
/** A confirmed order placed at `at`: its tax invoice is dated that day. */
const final = async (at = "2026-11-10T03:00:00Z", ...a: Parameters<typeof place>) => {
  const id = await place(...a);
  await db.update(salesOrders).set({ invoicedAt: new Date(at), createdAt: new Date(at) }).where(eq(salesOrders.id, id));
  return id;
};
/** An order not confirmed yet (awaiting payment): no tax invoice. */
const unconfirmed = async () => {
  const id = await place();
  await db.update(salesOrders).set({ status: "pending", invoiceStatus: "proforma", invoicedAt: null }).where(eq(salesOrders.id, id));
  return id;
};
const ids = async (range = {}) => (await xeroWaiting(db, range, TZ)).ready.map((r) => r.id);
const parse = (csv: string) => csv.split("\r\n").slice(1).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"')));
const col = (row: string[], h: string) => row[XERO_HEADERS.indexOf(h)];

describe("the Xero file", () => {
  it("has one line with GST (goods and delivery) and one without, adding up to the invoice", async () => {
    const id = await final("2026-11-10T03:00:00Z", [{ productId: cups, qty: 3, unitPriceCents: 333 }, { productId: rice, qty: 2, unitPriceCents: 505 }], 1500);
    const { csv } = await exportToXero(db, [id], "200", TZ);
    expect(csv.startsWith("*ContactName,EmailAddress")).toBe(true); // no byte-order mark
    const rows = parse(csv);
    expect(rows.map((r) => [col(r, "*UnitAmount"), col(r, "*TaxType"), col(r, "*AccountCode")])).toEqual([["24.99", "GST on Income", "200"], ["10.10", "GST Free Income", "200"]]);
    expect(col(rows[0], "*ContactName")).toBe('幸運麵館 "Lucky", Noodle');
    expect([col(rows[0], "*InvoiceDate"), col(rows[0], "*DueDate")]).toEqual(["10/11/2026", "26/11/2026"]);
    const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, id));
    // What Xero will work out: GST rounded on each line.
    const xero = rows.reduce((t, r) => { const c = Math.round(Number(col(r, "*UnitAmount")) * 100); return t + c + (col(r, "*TaxType") === "GST on Income" ? Math.round(c * 0.1) : 0); }, 0);
    expect(xero).toBe(so.totalCents);
  });

  it("is due the day it's issued when there's no due date, and notes store credit", () => {
    const row = parse(xeroCsv([{ number: "FP-1", contact: "A\n B", email: null, issued: "2026-11-30", due: null, taxableCents: 1000, freeCents: 0, gstCents: 100, totalCents: 1100, creditCents: 250 }], "200"))[0];
    expect([col(row, "*ContactName"), col(row, "*DueDate"), col(row, "Reference")]).toEqual(["A B", "30/11/2026", "Store credit used 2.50"]);
  });

  it("refuses an invoice Xero would total differently", () => {
    const ok = { number: "FP-1", contact: "A", email: null, issued: "2026-11-30", due: null, taxableCents: 1000, freeCents: 0, gstCents: 100, totalCents: 1100, creditCents: 0 };
    expect(xeroBlocker(ok)).toBeNull();
    expect(xeroBlocker({ ...ok, gstCents: 99, totalCents: 1099 })).toMatch(/add up/);
    expect(xeroBlocker({ ...ok, totalCents: 1101 })).toMatch(/add up/);
    expect(xeroBlocker({ ...ok, taxableCents: 0, gstCents: 0, totalCents: 0 })).toMatch(/no amount/);
  });
});

describe("what goes to Xero", () => {
  it("only tax invoices, by issue day in the business's timezone", async () => {
    await unconfirmed();
    const gone = await place();
    await cancelOrder(db, gone);
    const late = await final("2026-11-10T13:59:00Z"); // 11:59 pm on the 10th in Brisbane
    const next = await final("2026-11-10T14:00:00Z"); // midnight: the 11th
    expect(await ids()).toEqual([late, next]);
    expect(await ids({ to: "2026-11-10" })).toEqual([late]);
    expect(await ids({ from: "2026-11-11" })).toEqual([next]);
  });

  it("each once, even asked for twice at the same moment", async () => {
    const id = await final();
    const r = await Promise.allSettled([exportToXero(db, [id], "200", TZ), exportToXero(db, [id], "200", TZ)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await ids()).toEqual([]);
    await expect(exportToXero(db, [id], "200", TZ)).rejects.toThrow(/already been exported/);
  });

  it("leaves out ones that don't add up, without marking them", async () => {
    const good = await final();
    const bad = await final();
    await db.update(salesOrders).set({ gstCents: 1, totalCents: 1001 }).where(eq(salesOrders.id, bad));
    const w = await xeroWaiting(db, {}, TZ);
    expect([w.ready.map((r) => r.id), w.blocked.map((r) => r.id)]).toEqual([[good], [bad]]);
    expect((await exportToXero(db, [good, bad], "200", TZ)).count).toBe(1);
    expect((await xeroWaiting(db, {}, TZ)).blocked.map((r) => r.id)).toEqual([bad]);
    expect(await markInXero(db, [bad])).toBe(1);
    expect((await xeroWaiting(db, {}, TZ)).blocked).toEqual([]);
  });

  it("can be downloaded again, and undone", async () => {
    const id = await final();
    const at = new Date("2026-11-15T01:02:03.456Z");
    const first = await exportToXero(db, [id], "200", TZ, at);
    const [b] = await xeroBatches(db);
    expect(b).toEqual({ at, invoices: 1, totalCents: 1100 });
    expect((await xeroBatchCsv(db, b.at, "200", TZ)).csv).toBe(first.csv);
    expect(await undoXeroBatch(db, b.at)).toBe(1);
    expect(await ids()).toEqual([id]);
  });

  it("marks the ones entered before the export existed", async () => {
    const id = await final();
    const draft = await unconfirmed();
    expect(await markInXero(db, [id, draft])).toBe(1);
    expect(await ids()).toEqual([]);
  });
});

describe("changes after the export", () => {
  it("asks for Xero to be corrected when a tax invoice is changed after it went there", async () => {
    const id = await final();
    await exportToXero(db, [id], "200", TZ, new Date("2026-11-15T00:00:00Z"));
    expect(await xeroToFix(db)).toEqual([]);
    await updateStaffOrder(db, id, { ...base, lines: [{ productId: cups, qty: 2, unitPriceCents: 1000 }] }, "2026-11-10");
    expect((await xeroToFix(db)).map((r) => r.what)).toEqual(["changed"]);
    // Xero already has this number, so it doesn't go into another file.
    expect(await ids()).toEqual([]);
    await xeroFixed(db, id);
    expect(await xeroToFix(db)).toEqual([]);
  });

  it("asks for a cancelled one to be voided, until it's ticked off", async () => {
    const id = await final();
    await exportToXero(db, [id], "200", TZ);
    await cancelOrder(db, id);
    expect((await xeroToFix(db)).map((r) => r.what)).toEqual(["cancelled"]);
    await xeroFixed(db, id);
    expect(await xeroToFix(db)).toEqual([]);
    expect(await ids()).toEqual([]);
  });
});
