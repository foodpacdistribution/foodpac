import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { cartItems, customerPrices, customers, products, salesOrderItems, settings, users } from "./db/schema";
import { getSettings } from "./planning";
import { checkProductRow, guessProductMapping } from "./product-import";
import { deliveryDates, getCart, getProductBySku, listCatalog, placeOrder, STAFF_VIEWER } from "./shop";
import { cartonCost, cartonPrice } from "./stock-units";

vi.mock("next/server", () => ({ after: () => {} }));

// A whole carton has its own price (often less than a pack's × the packs), shown in the shop and
// charged when a customer orders by the carton.

let db: DB;
let userId: string;
let bowl: string;
let lid: string;
let plain: typeof customers.$inferSelect;
let cheaper: typeof customers.$inferSelect;
let dearer: typeof customers.$inferSelect;
let key = 0;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, deliveryDays: [0, 1, 2, 3, 4, 5, 6], minOrderCents: 0, deliveryFeeCents: 0 });
  [{ id: userId }] = await db.insert(users).values({ email: "buyer@x.test", name: "Buyer", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  // $5.13 a pack, 20 to a carton ($102.60), but $98 a carton.
  [{ id: bowl }, { id: lid }] = await db
    .insert(products)
    .values([
      { sku: "BOWL520", name: "Paper bowl 520ml", packSize: "20 packets / carton", unit: "packet", priceCents: 513, cartonPriceCents: 9800, cartonCostCents: 7400, costCents: 385, stock: 400 },
      { sku: "LID112", name: "Flat lid 112mm", packSize: "20 packets / carton", unit: "packet", priceCents: 325, stock: 400 },
    ])
    .returning({ id: products.id });
  [plain, cheaper, dearer] = await db
    .insert(customers)
    .values([
      { name: "Plain Cafe", approved: true, paymentTerms: "net30" },
      { name: "Cheaper Cafe", approved: true },
      { name: "Dearer Cafe", approved: true },
    ])
    .returning();
  // $4.50 a pack: 20 packs ($90) is less than the carton price, so that's their carton price.
  // $5.00 a pack: 20 packs ($100) is more, so they pay the carton price.
  await db.insert(customerPrices).values([
    { customerId: cheaper.id, productId: bowl, priceCents: 450 },
    { customerId: dearer.id, productId: bowl, priceCents: 500 },
  ]);
}, 30000);

describe("cartonPrice", () => {
  it("is the product's own carton price, never more than the packs at the customer's price", () => {
    expect(cartonPrice(513, 20, 9800)).toBe(9800);
    expect(cartonPrice(450, 20, 9800)).toBe(9000);
    expect(cartonPrice(513, 20, null)).toBe(10260);
    expect(cartonPrice(513, null, 9800)).toBeNull();
  });

  it("costs a carton at its own cost, else a pack's cost × the packs", () => {
    expect(cartonCost(385, 20, 7400)).toBe(7400);
    expect(cartonCost(385, 20, null)).toBe(7700);
    expect(cartonCost(null, 20, null)).toBeNull();
    expect(cartonCost(385, null, 7400)).toBeNull();
  });
});

describe("carton prices in the shop", () => {
  it("shows each customer their carton price", async () => {
    const carton = async (c: typeof customers.$inferSelect | null) => (await getProductBySku(db, c, "BOWL520"))?.cartonPriceCents;
    expect(await carton(plain)).toBe(9800);
    expect(await carton(cheaper)).toBe(9000);
    expect(await carton(dearer)).toBe(9800);
    // Without its own: a pack's × the packs.
    expect((await getProductBySku(db, plain, "LID112"))?.cartonPriceCents).toBe(6500);
  });

  it("shows no carton price to visitors, and never the product's own figure", async () => {
    const p = await getProductBySku(db, null, "BOWL520");
    expect(p?.cartonPriceCents).toBeNull();
    expect(p && "ownCartonCents" in p).toBe(false);
    const [inList] = (await listCatalog(db, null, { limit: 50 })).filter((x) => x.sku === "BOWL520");
    expect(inList.cartonPriceCents).toBeNull();
    expect("ownCartonCents" in inList).toBe(false);
  });

  it("charges cartons at the carton price in the cart and on the order", async () => {
    await db.insert(cartItems).values([
      { customerId: plain.id, productId: bowl, qty: 2, byCarton: true },
      { customerId: plain.id, productId: lid, qty: 3 },
    ]);
    const cart = await getCart(db, plain);
    expect(cart.find((l) => l.id === bowl)).toMatchObject({ units: 40, lineCents: 19600 });
    expect(cart.find((l) => l.id === lid)).toMatchObject({ units: 3, lineCents: 975 });

    const s = await getSettings(db);
    const so = await placeOrder(
      db,
      plain,
      userId,
      { idempotencyKey: `k${++key}`, method: "invoice", deliveryDate: deliveryDates(s)[0], recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, useCredit: false },
      s,
      true,
    );
    expect(so.subtotalCents).toBe(19600 + 975);
    const [line] = await db.select().from(salesOrderItems).where(eq(salesOrderItems.productId, bowl));
    expect(line).toMatchObject({ qty: 40, perCarton: 20, cartonPriceCents: 9800, unitPriceCents: 490, lineCents: 19600 });
  });

  it("keeps a customer's lower pack price when they order by the carton", async () => {
    await db.insert(cartItems).values({ customerId: cheaper.id, productId: bowl, qty: 1, byCarton: true });
    const [l] = await getCart(db, cheaper);
    expect(l.lineCents).toBe(9000);
  });
});

describe("carton prices in the product import", () => {
  it("finds the carton columns by name, next to the pack price and cost", () => {
    const m = guessProductMapping(["SKU", "Price", "Cost", "Carton price", "Carton cost"]);
    expect(m).toMatchObject({ sku: 0, price: 1, cost: 2, cartonPrice: 3, cartonCost: 4 });
    expect(guessProductMapping(["SKU", "整箱价", "整箱进价"])).toMatchObject({ cartonPrice: 1, cartonCost: 2 });
  });

  it("reads carton prices, and only those it's given", () => {
    expect(checkProductRow({ sku: "bowl520", cartonPrice: "98.00", cartonCost: "74" })).toEqual({ ok: true, value: { sku: "BOWL520", cartonPriceCents: 9800, cartonCostCents: 7400 } });
    expect(checkProductRow({ sku: "BOWL520", cartonPrice: "lots" })).toMatchObject({ ok: false });
  });
});

describe("prices for staff browsing the shop", () => {
  it("shows list prices and carton prices, with nothing to order", async () => {
    const p = await getProductBySku(db, STAFF_VIEWER, "BOWL520");
    expect(p).toMatchObject({ priceCents: 513, listPriceCents: 513, cartonPriceCents: 9800, staffView: true, favourite: false });
    expect(p && "ownCartonCents" in p).toBe(false);
    const [inList] = (await listCatalog(db, STAFF_VIEWER, { limit: 50 })).filter((x) => x.sku === "LID112");
    expect(inList).toMatchObject({ priceCents: 325, cartonPriceCents: 6500, staffView: true });
    // Customers and visitors aren't staff views.
    expect((await getProductBySku(db, plain, "BOWL520"))?.staffView).toBe(false);
    expect((await getProductBySku(db, null, "BOWL520"))?.staffView).toBe(false);
  });
});
