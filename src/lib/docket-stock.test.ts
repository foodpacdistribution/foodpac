import { PGlite } from "@electric-sql/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, deliveryDockets, type GoodsLine, inventoryMovements, invoiceNameMatches, orders, products, salesOrders, shippedInvoices, users } from "./db/schema";
import { leaveOutDockets, settleWaitingDockets, takeOffDocketStock, waitingDockets } from "./docket-stock";
import { norm, takeOffShipped } from "./shipped-stock";

vi.mock("server-only", () => ({}));

// Paper invoices the drivers photograph take their goods off stock when they go on the route.

const DATE = "2026-12-22";
let db: DB;
let userId: string;
let customerId: string;
const stockOf = async (sku: string) => (await db.select({ stock: products.stock }).from(products).where(eq(products.sku, sku)))[0].stock;
const statusOf = async (id: string) => (await db.select({ s: deliveryDockets.stockStatus }).from(deliveryDockets).where(eq(deliveryDockets.id, id)))[0].s;

/** A docket already on the route, as deliverDockets leaves it. */
async function docket(number: string | null, goods: GoodsLine[], over: Partial<typeof deliveryDockets.$inferInsert> = {}) {
  const [o] = await db
    .insert(orders)
    .values({ orderNumber: `${number ?? "DK"}-${Math.random().toString(36).slice(2, 7)}`, deliveryDate: DATE, customerName: "Sushi Mica", address: "1 Main St, Carole Park QLD 4300", source: "docket" })
    .returning({ id: orders.id });
  const [d] = await db
    .insert(deliveryDockets)
    .values({ deliveryDate: DATE, mime: "image/jpeg", bytes: 3, data: new Uint8Array([1, 2, 3]), readStatus: "read", orderNumber: number, customerName: "Sushi Mica", goods, orderId: o.id, addedAt: new Date(), ...over })
    .returning({ id: deliveryDockets.id });
  return { id: d.id, orderId: o.id };
}

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  [{ id: userId }] = await db.insert(users).values({ email: "d@x.test", name: "Sam", role: "driver", passwordHash: "x" }).returning({ id: users.id });
  [{ id: customerId }] = await db.insert(customers).values({ name: "Sushi Mica", address: "1 Main St, Carole Park QLD 4300" }).returning({ id: customers.id });
  await db.insert(products).values([
    { sku: "BOWL", name: "PAPER BOWL 520ml 纸碗", priceCents: 4000, stock: 100, unit: "packet", packSize: "20 packets / carton" },
    { sku: "RICE", name: "Obento Sushi Rice 10KG", priceCents: 1600, stock: 30, unit: "bag", packSize: "" },
    { sku: "YS2H", name: "YS sushi clam clear 2H", priceCents: 535, stock: 50, unit: "packet", packSize: "20 packets / carton" },
    { sku: "YS3H", name: "YS sushi clam clear 3H", priceCents: 694, stock: 50, unit: "packet", packSize: "20 packets / carton" },
  ]);
}, 30000);

describe("driver invoices and stock", () => {
  it("takes the goods off stock under the invoice number, cartons as packs", async () => {
    const d = await docket("INV002400", [
      { name: "PAPER BOWL 520ml 纸 碗", qty: 2, unit: "CTN", per: 10 },
      { name: "Obento Sushi Rice 10KG", qty: 3, unit: "BAG" },
    ]);
    expect(await takeOffDocketStock(db, [d.id], userId)).toEqual({ [d.id]: "taken" });
    expect(await stockOf("BOWL")).toBe(80);
    expect(await stockOf("RICE")).toBe(27);
    const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.referenceNumber, "INV002400"));
    expect(moves.map((m) => m.movementType)).toEqual(["shipped", "shipped"]);
    // Once only: going through again (or the same paper photographed twice) takes nothing more.
    expect(await takeOffDocketStock(db, [d.id], userId)).toEqual({});
    const again = await docket("INV002400", [{ name: "Obento Sushi Rice 10KG", qty: 3, unit: "BAG" }]);
    expect(await takeOffDocketStock(db, [again.id], userId)).toEqual({ [again.id]: "taken" });
    expect(await stockOf("RICE")).toBe(27);
    // And the PDF of the same invoice is then known as taken off.
    const pdf = await takeOffShipped(db, [{ number: "INV002400", customer: null, goods: [] }], {}, { apply: false });
    expect(pdf.invoices[0].done).toBe("before");
  });

  it("uses the product's carton size when the photo doesn't show one", async () => {
    const d = await docket("INV002401", [{ name: "PAPER BOWL 520ml 纸碗", qty: 1, unit: "CTN" }]);
    await takeOffDocketStock(db, [d.id], userId);
    expect(await stockOf("BOWL")).toBe(60);
  });

  it("takes nothing off an invoice with a line it isn't sure of, and the office finishes it", async () => {
    const d = await docket("INV002402", [
      { name: "Obento Sushi Rice 10KG", qty: 1, unit: "BAG" },
      { name: "YS sushi clam clear 2H 寿司盒", qty: 1, unit: "PKT" },
    ]);
    expect(await takeOffDocketStock(db, [d.id], userId)).toEqual({ [d.id]: "waiting" });
    expect(await stockOf("RICE")).toBe(27);
    const waiting = await waitingDockets(db);
    expect(waiting.map((w) => w.number)).toEqual(["INV002402"]);
    // The office picks the product on Inventory → Shipped invoices.
    await takeOffShipped(db, waiting, { "INV002402#1": (await db.select().from(products).where(eq(products.sku, "YS2H")))[0].id }, { apply: true, by: userId });
    await settleWaitingDockets(db);
    expect(await statusOf(d.id)).toBe("taken");
    expect(await waitingDockets(db)).toEqual([]);
    expect(await stockOf("RICE")).toBe(26);
    expect(await stockOf("YS2H")).toBe(49);
    // Picked once, remembered: the next invoice with that line comes off by itself.
    expect((await db.select().from(invoiceNameMatches).where(eq(invoiceNameMatches.nameKey, norm("YS sushi clam clear 2H 寿司盒")))).length).toBe(1);
    const next = await docket("INV002403", [{ name: "YS sushi clam clear 2H 寿司盒", qty: 2, unit: "PKT" }]);
    expect(await takeOffDocketStock(db, [next.id], userId)).toEqual({ [next.id]: "taken" });
    expect(await stockOf("YS2H")).toBe(47);
  });

  it("leaves this system's own orders alone: their stock was taken when they were placed", async () => {
    const d = await docket("SO-10050", [{ name: "Obento Sushi Rice 10KG", qty: 5, unit: "BAG" }]);
    const byLink = await docket("INV002999", [{ name: "Obento Sushi Rice 10KG", qty: 5, unit: "BAG" }]);
    await db.insert(salesOrders).values({
      number: "SO-10051",
      customerId,
      paymentMethod: "invoice",
      subtotalCents: 0,
      deliveryFeeCents: 0,
      gstCents: 0,
      totalCents: 0,
      deliveryDate: DATE,
      recipient: "Mica",
      address: "1 Main St",
      deliveryOrderId: byLink.orderId,
      idempotencyKey: "k-10051",
    });
    expect(await takeOffDocketStock(db, [d.id, byLink.id], userId)).toEqual({ [d.id]: "own", [byLink.id]: "own" });
    expect(await stockOf("RICE")).toBe(26);
  });

  it("lists an invoice with nothing read for the office, who can leave it out", async () => {
    const blank = await docket(null, []);
    const noGoods = await docket("INV002404", []);
    expect(await takeOffDocketStock(db, [blank.id, noGoods.id], userId)).toEqual({ [blank.id]: "waiting", [noGoods.id]: "waiting" });
    expect((await waitingDockets(db)).map((w) => w.docketId).sort()).toEqual([blank.id, noGoods.id].sort());
    expect(await leaveOutDockets(db, [blank.id, noGoods.id])).toBe(2);
    expect(await waitingDockets(db)).toEqual([]);
    // Left out, not taken off: the PDF can still take it off later.
    expect(await db.select().from(shippedInvoices).where(inArray(shippedInvoices.invoiceNumber, ["INV002404"]))).toEqual([]);
  });
});
