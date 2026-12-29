import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "@/lib/db";
import { cartItems, customers, favourites, products, salesOrders, settings, users } from "@/lib/db/schema";
import { translate } from "@/lib/i18n";
import * as zh from "@/lib/i18n/zh";

// A product that has sold out can't be ordered, however it got to the cart (My list especially).

const state = { db: null as unknown as DB, customer: null as unknown as typeof customers.$inferSelect, user: null as unknown as { id: string; email: string; shops: { id: string }[] } };
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => state.db }));
vi.mock("@/lib/auth/dal", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/dal")>()), assertCustomer: async () => ({ user: state.user, customer: state.customer }) }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "shop.test" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));

const { addManyToCart, addToCart, checkout } = await import("./shop");
const { getCart, listFavourites } = await import("@/lib/shop");

let cups: string;
let lids: string;
let key = 0;
const stock = (id: string, n: number) => state.db.update(products).set({ stock: n }).where(eq(products.id, id));
const left = async (id: string) => (await state.db.select({ n: products.stock }).from(products).where(eq(products.id, id)))[0].n;
const inCart = async () => (await getCart(state.db, state.customer)).map((l) => [l.name, l.qty, l.issue]);
const order = () => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ idempotencyKey: `k${++key}`, shop: state.customer.id, method: "bank_transfer", fulfil: "delivery", recipient: "Mei", address: "1 Main St" })) f.set(k, v);
  return checkout(undefined, f);
};

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  const db = (state.db = lite as unknown as DB);
  await db.insert(settings).values({ id: 1, deliveryDays: [1, 2, 3, 4, 5, 6, 7], minOrderCents: 0 });
  [state.customer] = await db.insert(customers).values({ name: "Sushi A" }).returning();
  const [u] = await db.insert(users).values({ email: "mei@x.test", name: "Mei", role: "customer", customerId: state.customer.id, passwordHash: "x" }).returning();
  state.user = { id: u.id, email: u.email, shops: [] };
  [{ id: cups }, { id: lids }] = await db.insert(products).values([{ sku: "CUP", name: "Cups", priceCents: 1000, stock: 5 }, { sku: "LID", name: "Lids", priceCents: 500, stock: 5 }]).returning({ id: products.id });
  await db.insert(favourites).values([cups, lids].map((productId) => ({ customerId: state.customer.id, productId })));
}, 30000);

beforeEach(async () => {
  await state.db.delete(cartItems);
  await state.db.delete(salesOrders);
  await stock(cups, 5);
  await stock(lids, 5);
});

describe("a product on My list that has sold out", () => {
  it("stays on the list, shown out of stock, but doesn't go in the cart", async () => {
    await stock(cups, 0);
    expect((await listFavourites(state.db, state.customer)).find((p) => p.id === cups)?.stock).toBe(0);
    expect(await addManyToCart([{ productId: cups, qty: 2 }])).toEqual({ ok: false, error: "Out of stock: Cups" });
    expect(await addToCart(cups, 1)).toEqual({ ok: false, error: "Cups is out of stock." });
    expect(await inCart()).toEqual([]);
  });

  it("is left out and named when it's added with others", async () => {
    await stock(cups, 0);
    expect(await addManyToCart([{ productId: cups, qty: 2 }, { productId: lids, qty: 3 }])).toEqual({ ok: true, message: "1 product added to cart. Out of stock, not added: Cups", data: { units: 3 } });
    expect(await inCart()).toEqual([["Lids", 3, null]]);
  });

  it("can't be ordered when it sells out once it's in the cart: nothing is placed or taken from stock", async () => {
    await addManyToCart([{ productId: cups, qty: 2 }, { productId: lids, qty: 1 }]);
    await stock(cups, 0);
    expect(await inCart()).toEqual([["Cups", 2, "Out of stock"], ["Lids", 1, null]]);
    expect(await order()).toEqual({ ok: false, error: "Cups: Out of stock." });
    expect(await state.db.select().from(salesOrders)).toEqual([]);
    expect([await left(cups), await left(lids)]).toEqual([0, 5]);
  });

  it("can't be ordered beyond what's left, and can within it", async () => {
    await addManyToCart([{ productId: cups, qty: 6 }]);
    expect(await order()).toEqual({ ok: false, error: "Cups: Only 5 in stock." });
    await state.db.delete(cartItems);
    await addManyToCart([{ productId: cups, qty: 5 }]);
    await expect(order()).rejects.toThrow("/checkout/done");
    expect(await left(cups)).toBe(0);
  });

  it("is said in Chinese too", () => {
    expect(translate(zh, "Out of stock: Cups")).toBe("没货：Cups");
    expect(translate(zh, "1 product added to cart. Out of stock, not added: Cups")).toBe("已加入 1 个商品。没货、未加入：Cups");
  });
});
