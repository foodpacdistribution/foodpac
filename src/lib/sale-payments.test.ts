import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { applyCreditToOrder, creditBalance, postCredit } from "./credit";
import { customers, products, salesOrders, settings, users } from "./db/schema";
import { accountStatement } from "./invoices";
import { amountDue } from "./money";
import { openBalance, cancelOrder } from "./shop";
import { paymentsFor, recordPayment, voidPayment } from "./sale-payments";
import { createStaffOrder, updateStaffOrder } from "./staff-orders";

let db: DB;
let cust: string;
let staff: string;
let cups: string;
const today = "2026-11-10";
let key = 0;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  [{ id: staff }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 4000, stock: 1000 }).returning({ id: products.id });
  await customer();
}, 30000);

const customer = async () => {
  [{ id: cust }] = await db.insert(customers).values({ name: `Customer ${++key}`, paymentTerms: "net14" }).returning({ id: customers.id });
};
const base = { deliveryDate: "2026-11-12", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0 };
const line = (qty: number) => ({ ...base, lines: [{ productId: cups, qty, unitPriceCents: 1000 }] });
/** 10 cups: $100 + GST = $110. */
const place = () => createStaffOrder(db, staff, { ...line(10), customerId: cust, method: "invoice", idempotencyKey: `k${++key}` }, today);
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];
const pay = (id: string, amountCents?: number) => recordPayment(db, id, { amountCents, method: "bank_transfer", paidOn: today, reference: "TT-1" }, today, staff);

describe("paying an order in parts", () => {
  it("owes the rest after a part, and is paid once it's all in", async () => {
    const so = await place();
    const part = await pay(so.id, 4000);
    expect(part).toMatchObject({ paymentStatus: "unpaid", paidCents: 4000, paidAt: null });
    expect(amountDue(part)).toBe(7000);
    const full = await pay(so.id, 7000);
    expect(full).toMatchObject({ paymentStatus: "paid", paidCents: 11000 });
    expect(full.paidAt).toBeInstanceOf(Date);
    expect((await paymentsFor(db, so.id)).map((p) => [p.amountCents, p.reference, p.by])).toEqual([[4000, "TT-1", "Office"], [7000, "TT-1", "Office"]]);
  });

  it("takes everything due when no amount is given", async () => {
    const so = await place();
    await pay(so.id, 1);
    expect(await pay(so.id)).toMatchObject({ paymentStatus: "paid", paidCents: 11000 });
  });

  it("refuses too much, nothing, the future, a paid, card or cancelled order", async () => {
    const so = await place();
    await expect(pay(so.id, 11001)).rejects.toThrow(/more than the \$110\.00/);
    for (const bad of [0, -5, 1.5]) await expect(pay(so.id, bad)).rejects.toThrow(/Enter the amount/);
    await expect(recordPayment(db, so.id, { amountCents: 1, method: "cash", paidOn: "2026-11-11" }, today, staff)).rejects.toThrow(/future/);
    expect(await paymentsFor(db, so.id)).toEqual([]);
    await pay(so.id);
    await expect(pay(so.id, 1)).rejects.toThrow(/already paid/);
    const card = await place();
    await db.update(salesOrders).set({ paymentMethod: "card" }).where(eq(salesOrders.id, card.id));
    await expect(pay(card.id)).rejects.toThrow(/Stripe/);
    const gone = await place();
    await cancelOrder(db, gone.id);
    await expect(pay(gone.id)).rejects.toThrow(/cancelled/);
  });

  it("only one of two payments of the whole amount goes through", async () => {
    const so = await place();
    const r = await Promise.allSettled([pay(so.id, 11000), pay(so.id, 11000)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await get(so.id)).toMatchObject({ paidCents: 11000, paymentStatus: "paid" });
  });

  it("a removed payment stays on record and is owed again, once", async () => {
    const so = await place();
    await pay(so.id, 4000);
    await pay(so.id);
    const [first] = await paymentsFor(db, so.id);
    await voidPayment(db, first.id, staff);
    expect(await get(so.id)).toMatchObject({ paidCents: 7000, paymentStatus: "unpaid", paidAt: null });
    await expect(voidPayment(db, first.id, staff)).rejects.toThrow(/already been removed/);
    expect(await get(so.id)).toMatchObject({ paidCents: 7000 });
    const rows = await paymentsFor(db, so.id);
    expect(rows).toHaveLength(2);
    expect(rows.filter((p) => !p.voidedAt).reduce((t, p) => t + p.amountCents, 0)).toBe(7000);
  });

  it("adds up with store credit", async () => {
    await customer();
    await postCredit(db, { customerId: cust, type: "manual_credit", amount: 50, sourceType: "manual", description: "x", by: staff });
    const so = await place();
    await pay(so.id, 9000);
    // Asks for $50 of credit, but only $20 is left to pay.
    expect(await db.transaction((tx) => applyCreditToOrder(tx as unknown as DB, so.id, 5000, staff))).toBe(2000);
    expect(await get(so.id)).toMatchObject({ creditAppliedCents: 2000, paidCents: 9000, paymentStatus: "paid" });
  });
});

describe("what a part-paid customer owes", () => {
  it("counts only the rest, on the statement and against the credit limit", async () => {
    await customer();
    const so = await place();
    await pay(so.id, 4000);
    expect(await openBalance(db, cust)).toBe(7000);
    expect(await accountStatement(db, cust, today, "Australia/Brisbane")).toMatchObject({ owingCents: 7000, invoices: [{ totalCents: 7000 }] });
  });
});

describe("changing or cancelling an order money came in for", () => {
  it("can't be cancelled; cut below what was paid, the rest becomes store credit", async () => {
    await customer();
    const so = await place();
    await pay(so.id, 4000);
    await expect(cancelOrder(db, so.id)).rejects.toThrow(/\$40\.00 has been received/);
    expect(await updateStaffOrder(db, so.id, line(2), today, staff)).toMatchObject({ creditedCents: 1800 });
    expect(await get(so.id)).toMatchObject({ status: "confirmed", totalCents: 2200, paidCents: 2200, paymentStatus: "paid" });
    expect(await creditBalance(db, cust)).toBe(18);
    expect((await paymentsFor(db, so.id)).map((p) => [p.amountCents, p.notes, p.voidedAt])).toEqual([[2200, "$18.00 turned into store credit: order reduced", null]]);
  });

  it("is paid when cut down to what was received, and owes the rest when it grows", async () => {
    const so = await place();
    await pay(so.id, 5500);
    await updateStaffOrder(db, so.id, line(5), today);
    expect(await get(so.id)).toMatchObject({ totalCents: 5500, paymentStatus: "paid" });
    await updateStaffOrder(db, so.id, line(6), today);
    const now = await get(so.id);
    expect(now).toMatchObject({ totalCents: 6600, paymentStatus: "unpaid", paidAt: null });
    expect(amountDue(now)).toBe(1100);
  });

  it("gives back only the credit it no longer needs", async () => {
    await customer();
    await postCredit(db, { customerId: cust, type: "manual_credit", amount: 60, sourceType: "manual", description: "x", by: staff });
    const so = await place();
    await db.transaction((tx) => applyCreditToOrder(tx as unknown as DB, so.id, 6000, staff));
    await pay(so.id, 4000);
    await updateStaffOrder(db, so.id, line(5), today);
    expect(await get(so.id)).toMatchObject({ totalCents: 5500, paidCents: 4000, creditAppliedCents: 1500, paymentStatus: "paid" });
  });

  it("leaves orders marked paid before payments were recorded as they are", async () => {
    const so = await place();
    await db.update(salesOrders).set({ paymentStatus: "paid", paidAt: sql`now()` }).where(eq(salesOrders.id, so.id));
    await updateStaffOrder(db, so.id, line(9), today);
    expect(await get(so.id)).toMatchObject({ paymentStatus: "paid", paidCents: 0 });
  });
});
