import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { inventoryMovements, invoiceNameMatches, products, shippedInvoices, users } from "./db/schema";
import { norm, shippedUnits, takeOffShipped, type ShippedInvoiceIn } from "./shipped-stock";

vi.mock("server-only", () => ({}));

// Goods on the old system's invoices come off stock here, matched by name, once per invoice.

let db: DB;
let userId: string;
const stockOf = async (sku: string) => (await db.select({ stock: products.stock }).from(products).where(eq(products.sku, sku)))[0].stock;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  [{ id: userId }] = await db.insert(users).values({ email: "a@x.test", name: "Admin", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  await db.insert(products).values([
    { sku: "DIMSIM", name: "TRUE TASTE Pork dim sim 猪肉点心 12pkt/ctn", priceCents: 1170, stock: 100, unit: "packet", packSize: "12 packets / carton" },
    { sku: "RICE", name: "Obento Sushi Rice 10KG", priceCents: 1600, stock: 30, unit: "bag", packSize: "" },
    { sku: "TISSUE", name: "QUOKKA ultra soft facial tissue hard box 餐巾纸 2ply/200sheets*54box/ctn", priceCents: 4800, stock: 5, unit: "carton", packSize: "" },
    { sku: "YS2H", name: "YS sushi clam clear 2H 透明寿司盒 100pc*20pk/ctn", priceCents: 535, stock: 50, unit: "packet", packSize: "20 packets / carton" },
    { sku: "YS3H", name: "YS sushi clam clear 3H 透明寿司盒 100pc*20pk/ctn", priceCents: 694, stock: 50, unit: "packet", packSize: "20 packets / carton" },
    { sku: "OIL", name: "MASTER CHEF vegetable oil 蔬菜油 20L Jerry Can", priceCents: 5200, stock: 1, unit: "each", packSize: "" },
  ]);
}, 30000);

const inv = (number: string, goods: ShippedInvoiceIn["goods"], customer = "Sushi Mica (Carole Park)"): ShippedInvoiceIn => ({ number, customer, goods });

describe("shippedUnits", () => {
  it("turns cartons into packs with the carton size on the invoice, else the product's", () => {
    expect(shippedUnits({ qty: 2, unit: "CTN", per: 12 }, { unit: "packet", packSize: "" })).toEqual({ units: 24 });
    expect(shippedUnits({ qty: 2, unit: "CTN", per: 1 }, { unit: "packet", packSize: "10 packets / carton" })).toEqual({ units: 20 });
    expect(shippedUnits({ qty: 3, unit: "Ctn", per: 1 }, { unit: "carton", packSize: "" })).toEqual({ units: 3 });
    expect(shippedUnits({ qty: 6, unit: "PKT", per: 1 }, { unit: "packet", packSize: "12 packets / carton" })).toEqual({ units: 6 });
  });

  it("won't guess", () => {
    expect(shippedUnits({ qty: 1, unit: "CTN", per: 1 }, { unit: "packet", packSize: "" })).toHaveProperty("error");
    expect(shippedUnits({ qty: 3, unit: "PKT", per: 1 }, { unit: "carton", packSize: "20 packets / carton" })).toHaveProperty("error");
    expect(shippedUnits({ qty: null, unit: "PKT", per: 1 }, { unit: "packet", packSize: "" })).toHaveProperty("error");
  });
});

describe("takeOffShipped", () => {
  // Names as the PDF reader gives them: wrapped lines joined with spaces, Chinese split too.
  const first = [
    inv("INV002267", [
      { name: "TRUE TASTE Pork dim sim 猪肉 点心 12pkt/ctn", qty: 1, unit: "CTN", per: 12 },
      { name: "TRUE TASTE Pork dim sim 猪肉 点心 12pkt/ctn", qty: 5, unit: "PKT", per: 1 },
      { name: "MASTER CHEF vegetable oil 蔬 菜油 20L Jerry Can", qty: 3, unit: "PKT", per: 1 },
    ]),
    inv("INV002289", [{ name: "Obento Sushi Rice 10KG", qty: 10, unit: "BAG", per: 1 }], "Bees Knees Sushi"),
  ];

  it("shows what comes off per product without saving anything", async () => {
    const r = await takeOffShipped(db, first, {}, { apply: false });
    expect(r.unresolved).toBe(0);
    expect(r.applied).toBe(2);
    expect(r.products.map((p) => [p.sku, p.oldStock, p.takeOff, p.newStock, p.short])).toEqual([
      ["OIL", 1, 3, 0, true],
      ["RICE", 30, 10, 20, false],
      ["DIMSIM", 100, 17, 83, false],
    ]);
    expect(await stockOf("DIMSIM")).toBe(100);
  });

  it("never takes a similar name for its neighbour, and asks instead", async () => {
    const r = await takeOffShipped(db, [inv("INV9", [{ name: "YS sushi clam clear 2H 透明寿司盒 100pc*20pk", qty: 1, unit: "PKT", per: 1 }])], {}, { apply: false });
    const [line] = r.invoices[0].lines;
    expect(line.product).toBeUndefined();
    expect(line.suggestion?.sku).toBe("YS2H");
    expect(line.error).toMatch(/confirm/);
    expect(line.candidates.slice(0, 2).map((c) => c.sku).sort()).toEqual(["YS2H", "YS3H"]);
    expect(r.unresolved).toBe(1);
    await expect(takeOffShipped(db, r.invoices.map((i) => ({ number: i.number, customer: i.customer, goods: i.lines })), {}, { apply: true })).rejects.toThrow(/need a product/);
  });

  it("takes a line picked by hand, and leaves out a line left out", async () => {
    const goods = [
      { name: "YS clam 2H", qty: 2, unit: "PKT", per: 1 },
      { name: "Something we don't sell", qty: 1, unit: "PKT", per: 1 },
    ];
    const yes = (await db.select({ id: products.id }).from(products).where(eq(products.sku, "YS2H")))[0].id;
    const r = await takeOffShipped(db, [inv("INV8", goods)], { "INV8#0": yes, "INV8#1": null }, { apply: false });
    expect(r.unresolved).toBe(0);
    expect(r.invoices[0].lines.map((l) => [l.match, l.skipped ?? false, l.units])).toEqual([
      ["picked", false, 2],
      [undefined, true, undefined],
    ]);
  });

  it("takes invoices off once, each line in the ledger under its invoice number", async () => {
    const r = await takeOffShipped(db, first, {}, { apply: true, by: userId });
    expect(r.applied).toBe(2);
    expect(await stockOf("DIMSIM")).toBe(83);
    expect(await stockOf("RICE")).toBe(20);
    expect(await stockOf("OIL")).toBe(0);
    const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.referenceNumber, "INV002267"));
    expect(moves.map((m) => [m.sku, Number(m.qty), m.movementType, m.referenceType, m.note]).sort()).toEqual([
      ["DIMSIM", -17, "shipped", "invoice", "Shipped · Sushi Mica (Carole Park)"],
      ["OIL", -1, "shipped", "invoice", "Shipped · Sushi Mica (Carole Park)"],
    ]);

    // The same PDFs again, with a new one and one listed twice: only the new one comes off.
    const again = await takeOffShipped(db, [...first, inv("INV002290", [{ name: "Obento Sushi Rice 10KG", qty: 1, unit: "BAG", per: 1 }]), inv("INV002290", [])], {}, { apply: true, by: userId });
    expect(again.invoices.map((i) => [i.number, i.done ?? null])).toEqual([
      ["INV002267", "before"],
      ["INV002289", "before"],
      ["INV002290", null],
      ["INV002290", "twice"],
    ]);
    expect(await stockOf("DIMSIM")).toBe(83);
    expect(await stockOf("RICE")).toBe(19);
    expect((await db.select().from(shippedInvoices)).map((s) => s.invoiceNumber).sort()).toEqual(["INV002267", "INV002289", "INV002290"]);
  });

  it("remembers an invoice whose products were already at zero", async () => {
    await takeOffShipped(db, [inv("INV7", [{ name: "MASTER CHEF vegetable oil 蔬菜油 20L Jerry Can", qty: 2, unit: "PKT", per: 1 }])], {}, { apply: true });
    await db.update(products).set({ stock: 10 }).where(eq(products.sku, "OIL"));
    const r = await takeOffShipped(db, [inv("INV7", [{ name: "MASTER CHEF vegetable oil 蔬菜油 20L Jerry Can", qty: 2, unit: "PKT", per: 1 }])], {}, { apply: true });
    expect(r.invoices[0].done).toBe("before");
    expect(await stockOf("OIL")).toBe(10);
  });

  it("takes whole cartons off a product sold by the carton", async () => {
    await takeOffShipped(db, [inv("INV6", [{ name: "QUOKKA ultra soft facial tissue hard box 餐巾纸 2ply/200sheets*54box/ctn", qty: 3, unit: "CTN", per: 1 }])], {}, { apply: true });
    expect(await stockOf("TISSUE")).toBe(2);
  });

  it("remembers a name picked by hand, and a line left out, for the next invoices", async () => {
    const [{ id: rice }] = await db.select({ id: products.id }).from(products).where(eq(products.sku, "RICE"));
    // The old system calls it something else: picked by hand once…
    const first = inv("INV20", [
      { name: "Obento sushi rice 10 kilo bag", qty: 1, unit: "BAG", per: 1 },
      { name: "Delivery charge", qty: 1, unit: "EA", per: 1 },
    ]);
    await takeOffShipped(db, [first], { "INV20#0": rice, "INV20#1": null }, { apply: true, by: userId });
    const before = await stockOf("RICE");
    // …and matched the same way on the next invoice, without asking.
    const next = inv("INV21", [
      { name: "OBENTO Sushi Rice 10 kilo bag", qty: 2, unit: "BAG", per: 1 },
      { name: "delivery  charge", qty: 1, unit: "EA", per: 1 },
    ]);
    const r = await takeOffShipped(db, [next], {}, { apply: false });
    expect(r.unresolved).toBe(0);
    expect(r.invoices[0].lines[0]).toMatchObject({ match: "remembered", units: 2, product: { sku: "RICE" } });
    expect(r.invoices[0].lines[1]).toMatchObject({ match: "remembered", skipped: true });
    await takeOffShipped(db, [next], {}, { apply: true, by: userId });
    expect(await stockOf("RICE")).toBe(before - 2);
  });

  it("still takes the product with the very same name over a remembered one", async () => {
    await db.insert(invoiceNameMatches).values({ nameKey: norm("Obento Sushi Rice 10KG"), productId: (await db.select({ id: products.id }).from(products).where(eq(products.sku, "OIL")))[0].id });
    const r = await takeOffShipped(db, [inv("INV22", [{ name: "Obento Sushi Rice 10KG", qty: 1, unit: "BAG", per: 1 }])], {}, { apply: false });
    expect(r.invoices[0].lines[0]).toMatchObject({ match: "name", product: { sku: "RICE" } });
  });
});
