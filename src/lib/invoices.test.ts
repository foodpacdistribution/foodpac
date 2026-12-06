import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, deliveryEvents, deliveryProofs, products, salesOrders, settings, users } from "./db/schema";
import { MAX_PRINT, printIds } from "./invoice-print";
import { accountStatement, invoiceDelivery, invoicesToPrint } from "./invoices";
import { sendInvoice } from "./notify";
import { cancelOrder } from "./shop";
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
  await db.insert(settings).values({ id: 1, bankDetails: "BSB 123-456 Acc 7890" }).onConflictDoNothing();
  [{ id: staff }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cust }] = await db.insert(customers).values({ name: "Lucky Noodle Bar", email: "accounts@lucky.test", paymentTerms: "net14" }).returning({ id: customers.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 4000, stock: 100 }).returning({ id: products.id });
}, 30000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const base = { deliveryDate: "2026-11-12", recipient: "Mei", phone: null, address: "1 Main St, Sunnybank", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0 };
const place = (qty: number) =>
  createStaffOrder(db, staff, { ...base, customerId: cust, lines: [{ productId: cups, qty, unitPriceCents: 1000 }], method: "invoice", idempotencyKey: `k${++key}` }, today);
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];

describe("the tax invoice", () => {
  it("is issued when the order is placed, and can still be changed: stock follows and the change is noted", async () => {
    const before = (await db.select({ stock: products.stock }).from(products).where(eq(products.id, cups)))[0].stock;
    const so = await place(2);
    expect(so.invoiceStatus).toBe("final");
    expect(so.invoicedAt).toBeInstanceOf(Date);
    expect((await get(so.id)).invoiceChangedAt).toBeNull();
    await updateStaffOrder(db, so.id, { ...base, lines: [{ productId: cups, qty: 3, unitPriceCents: 1000 }] }, today);
    const after = await get(so.id);
    expect(after).toMatchObject({ subtotalCents: 3000, invoiceStatus: "final", invoicedAt: so.invoicedAt });
    expect(after.invoiceChangedAt).toBeInstanceOf(Date);
    expect((await db.select({ stock: products.stock }).from(products).where(eq(products.id, cups)))[0].stock).toBe(before - 3);
  });

  it("can be changed after delivery, but not the delivery day or address", async () => {
    const so = await place(4);
    await db.update(salesOrders).set({ fulfilment: "loaded" }).where(eq(salesOrders.id, so.id));
    const before = (await db.select({ stock: products.stock }).from(products).where(eq(products.id, cups)))[0].stock;
    await expect(updateStaffOrder(db, so.id, { ...base, deliveryDate: "2026-11-13", lines: [{ productId: cups, qty: 4, unitPriceCents: 1000 }] }, today)).rejects.toThrow(/shipped/);
    // One came back: it's back on the shelf.
    await updateStaffOrder(db, so.id, { ...base, lines: [{ productId: cups, qty: 3, unitPriceCents: 1000 }] }, today);
    expect((await get(so.id)).subtotalCents).toBe(3000);
    expect((await db.select({ stock: products.stock }).from(products).where(eq(products.id, cups)))[0].stock).toBe(before + 1);
  });

  it("isn't issued for a cancelled order's changes", async () => {
    const gone = await place(1);
    await cancelOrder(db, gone.id);
    await expect(updateStaffOrder(db, gone.id, { ...base, lines: [{ productId: cups, qty: 2, unitPriceCents: 1000 }] }, today)).rejects.toThrow(/cancelled/);
  });
});

describe("statement of account", () => {
  it("lists final unpaid invoices only, flagging overdue ones", async () => {
    const before = await accountStatement(db, cust, today, "Australia/Brisbane");
    const old = await place(4); // due 26 Nov
    const pending = await place(9); // not confirmed yet: not on the statement
    await db.update(salesOrders).set({ status: "pending", invoiceStatus: "proforma", invoicedAt: null }).where(eq(salesOrders.id, pending.id));
    const s = await accountStatement(db, cust, "2026-11-30", "Australia/Brisbane");
    expect(s.invoices.length).toBe(before.invoices.length + 1);
    expect(s.invoices.find((r) => r.id === old.id)).toMatchObject({ totalCents: 4400, overdue: true });
    expect(s.owingCents - before.owingCents).toBe(4400);
  });
});

describe("emailing the final invoice", () => {
  it("refuses an order that isn't confirmed", async () => {
    const so = await place(1);
    await db.update(salesOrders).set({ status: "pending", invoiceStatus: "proforma", invoicedAt: null }).where(eq(salesOrders.id, so.id));
    expect(await sendInvoice(db, so.id)).toMatchObject({ sent: false, reason: expect.stringMatching(/isn't confirmed/) });
  });

  it("sends the invoice with the statement and records when it went", async () => {
    vi.stubEnv("RESEND_API_KEY", "test");
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const so = await place(2);
    const r = await sendInvoice(db, so.id);
    expect(r).toEqual({ sent: true, to: "accounts@lucky.test" });
    const body = JSON.parse((fetch.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.to).toBe("accounts@lucky.test");
    expect(body.subject).toContain(`Tax invoice ${so.number.replace("SO-", "INV-")}`);
    expect(body.html).toContain("Statement of account");
    expect(body.html).toContain("(this invoice)");
    expect(body.text).toMatch(/Total owing \$/);
    // The invoice itself is attached.
    expect(body.attachments.map((a: { filename: string }) => a.filename)).toEqual([`Invoice ${so.number.replace("SO-", "INV-")}.pdf`]);
    expect(Buffer.from(body.attachments[0].content, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(await get(so.id)).toMatchObject({ invoiceSentTo: "accounts@lucky.test" });
    expect((await get(so.id)).invoiceSentAt).toBeInstanceOf(Date);
  });

  it("doesn't record a send that failed", async () => {
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const so = await place(1);
    expect((await sendInvoice(db, so.id)).sent).toBe(false);
    expect((await get(so.id)).invoiceSentAt).toBeNull();
  });
});

describe("proof of delivery on the invoice", () => {
  it("is empty until delivered, then shows who signed, when, and the signature", async () => {
    const so = await get((await place(1)).id);
    expect(so.deliveryOrderId).toBeTruthy();
    expect(await invoiceDelivery(db, so, "Australia/Brisbane")).toBeNull();

    const [ev] = await db
      .insert(deliveryEvents)
      .values({ orderId: so.deliveryOrderId!, type: "delivered", recipient: "Mei", createdAt: new Date("2026-11-12T00:42:00Z") })
      .returning();
    const [sig] = await db
      .insert(deliveryProofs)
      .values({ orderId: so.deliveryOrderId!, eventId: ev.id, kind: "signature", mime: "image/png", bytes: 3, data: new Uint8Array([1, 2, 3]), sha256: "x" })
      .returning({ id: deliveryProofs.id });

    expect(await invoiceDelivery(db, so, "Australia/Brisbane")).toEqual({
      at: "12 November 2026 at 10:42 am",
      recipient: "Mei",
      signatureUrl: `/api/proofs/${sig.id}`,
    });
  });
});

describe("printing several invoices", () => {
  it("gives each order its own lines, dates and signature, in the order asked for", async () => {
    const a = await place(1);
    const b = await place(2);
    const c = await place(3);
    // b's tax invoice is dated the 10th; a and c aren't confirmed yet, so they're dated the day they're printed.
    await db.update(salesOrders).set({ invoiceDate: "2026-11-10" }).where(eq(salesOrders.id, b.id));
    for (const x of [a, c]) await db.update(salesOrders).set({ status: "pending", invoiceStatus: "proforma", invoicedAt: null }).where(eq(salesOrders.id, x.id));
    const soB = await get(b.id);
    // Delivered on the second try: the invoice shows the latest delivery and its signature only.
    for (const [recipient, at] of [["Ann", "2026-11-12T00:10:00Z"], ["Mei", "2026-11-12T00:42:00Z"]]) {
      const [ev] = await db.insert(deliveryEvents).values({ orderId: soB.deliveryOrderId!, type: "delivered", recipient, createdAt: new Date(at) }).returning();
      await db.insert(deliveryProofs).values({ orderId: soB.deliveryOrderId!, eventId: ev.id, kind: "signature", mime: "image/png", bytes: 3, data: new Uint8Array([1, 2, 3]), sha256: "x" });
    }
    const list = await invoicesToPrint(db, { ids: [c.id, "00000000-0000-4000-8000-000000000000", b.id, a.id] }, "Australia/Brisbane", new Date("2026-11-20T03:00:00Z"));
    expect(list.map((i) => i.so.id)).toEqual([c.id, b.id, a.id]);
    expect(list.map((i) => i.items.map((it) => it.qty))).toEqual([[3], [2], [1]]);
    expect(list.map((i) => i.issued)).toEqual(["20 November 2026", "10 November 2026", "20 November 2026"]);
    expect(list.map((i) => i.delivery?.recipient)).toEqual([undefined, "Mei", undefined]);
    expect(list[1].delivery).toEqual(await invoiceDelivery(db, soB, "Australia/Brisbane"));
  });

  it("finds them by delivery order too", async () => {
    const a = await get((await place(1)).id);
    const b = await get((await place(1)).id);
    const list = await invoicesToPrint(db, { deliveries: [b.deliveryOrderId!, a.deliveryOrderId!] }, "Australia/Brisbane");
    expect(list.map((i) => i.so.id)).toEqual([b.id, a.id]);
    expect(await invoicesToPrint(db, { ids: [] }, "Australia/Brisbane")).toEqual([]);
  });

  it("reads the ids in the address", () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    expect(printIds(undefined)).toEqual([]);
    expect(printIds(`${id(2)},junk,${"-".repeat(36)},${id(1)},${id(2)}`)).toEqual([id(2), id(1)]);
    expect(printIds(Array.from({ length: 250 }, (_, i) => id(i)).join(","))).toHaveLength(MAX_PRINT);
  });
});
