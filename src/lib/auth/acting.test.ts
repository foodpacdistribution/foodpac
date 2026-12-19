import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "../db";
import { cartItems, customers, favourites, products, type Role, salesOrderEvents, salesOrderItems, salesOrders, settings, users } from "../db/schema";

// Office staff opening a customer's account in the shop, to fill their list and cart for them.

const state = { db: null as unknown as DB, after: 0 };
const jar = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("../db", async (orig) => ({ ...(await orig<typeof import("../db")>()), getDb: async () => state.db }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => void state.after++ }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "shop.test" }),
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined), has: (k: string) => jar.has(k), set: (k: string, v: string) => void jar.set(k, v), delete: (k: string) => void jar.delete(k) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret-1234");

const { getCurrentCustomer, getCurrentUser, requireShopper } = await import("./dal");
const { passwordStamp } = await import("./password");
const { SESSION_COOKIE, signSession } = await import("./session");
const { NextRequest } = await import("next/server");
const { proxy } = await import("@/proxy");
const { leaveCustomer, logout, openAsCustomer, switchRole } = await import("@/app/actions/auth");
const { addToCart, changeOrder, checkout, setFavourite, setMyRestockEmails, setMyTexts } = await import("@/app/actions/shop");
const { orderVersion } = await import("../customer-order-edit");

const signIn = async (role: Role, as?: string, extraRoles: Role[] = []) => {
  const [u] = await state.db.insert(users).values({ email: `${role}@x.test`, name: "Amy Office", role, extraRoles, passwordHash: "salt:hash" }).returning();
  jar.set(SESSION_COOKIE, await signSession({ sub: u.id, role, name: u.name, driverId: null, stamp: passwordStamp("salt:hash"), as }));
  return u;
};
/** Where the proxy sends this device for a page, or null when it lets it through. */
const sentTo = async (path: string) => {
  const r = await proxy(new NextRequest(`http://shop.test${path}`, { headers: { cookie: `${SESSION_COOKIE}=${jar.get(SESSION_COOKIE)}` } }));
  return r.headers.get("location");
};
let cafe: string;
let off: string;
let fresh: string;
let cup: string;
beforeEach(async () => {
  jar.clear();
  state.after = 0;
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
  await state.db.insert(settings).values({ id: 1, deliveryFeeCents: 0, minOrderCents: 0 }).onConflictDoNothing();
  [{ id: cup }] = await state.db.insert(products).values({ sku: "CUP", name: "Cups", category: "Cups & lids", unit: "carton", priceCents: 1000, stock: 50 }).returning();
  [{ id: cafe }, { id: off }, { id: fresh }] = await state.db
    .insert(customers)
    .values([{ name: "Cafe", approved: true }, { name: "Closed", approved: true, active: false }, { name: "New", approved: false }])
    .returning();
}, 30000);

describe("opening a customer's account", () => {
  it.each(["admin", "dispatcher"] as const)("puts what a %s adds in the customer's cart and list", async (role) => {
    const u = await signIn(role);
    await expect(openAsCustomer(cafe)).rejects.toThrow("to /products");
    expect(jar.get("acting")).toBe(cafe);
    expect(await getCurrentUser()).toMatchObject({ id: u.id, role, actingFor: { id: cafe, name: "Cafe" } });
    expect((await requireShopper()).customerId).toBe(cafe);
    expect(await sentTo("/portal/list")).toBeNull();
    expect(await sentTo("/admin")).toBeNull();

    expect(await addToCart(cup, 2)).toMatchObject({ ok: true });
    expect(await setFavourite(cup, true)).toMatchObject({ ok: true });
    expect(await state.db.select().from(cartItems)).toMatchObject([{ customerId: cafe, qty: 2 }]);
    expect(await state.db.select().from(favourites)).toMatchObject([{ customerId: cafe, addedBy: u.id }]);
    // No shop account of their own was made on the way.
    expect(await state.db.select().from(customers)).toHaveLength(3);

    await expect(leaveCustomer()).rejects.toThrow(`to /admin/customers/${cafe}#cart`);
    expect(jar.has("acting")).toBe(false);
    expect((await getCurrentUser())!.actingFor).toBeNull();
    expect((await getCurrentCustomer())?.customer.id ?? null).toBe(role === "admin" ? u.id : null);
  });

  it("places and changes orders as the staff member, for the customer", async () => {
    const u = await signIn("dispatcher", cafe);
    await addToCart(cup, 2);
    const f = new FormData();
    for (const [k, v] of Object.entries({ idempotencyKey: "k", shop: cafe, method: "bank_transfer", recipient: "Cafe", address: "1 Test St" })) f.set(k, v);
    await expect(checkout(undefined, f)).rejects.toThrow(/^to \/checkout\/done/);
    const [so] = await state.db.select().from(salesOrders);
    expect(so).toMatchObject({ customerId: cafe, userId: u.id });
    const items = await state.db.select().from(salesOrderItems);
    state.after = 0;
    expect(await changeOrder(so.id, [{ productId: cup, qty: 3, byCarton: false }], orderVersion(so, items))).toMatchObject({ ok: true });
    expect(await state.db.select().from(salesOrderEvents)).toMatchObject([{ kind: "edited", userId: u.id }]);
    // Not flagged to the office as the customer's change.
    expect((await state.db.select().from(salesOrders))[0].customerChangedAt).toBeNull();
    expect(state.after).toBe(0);
  });

  it("leaves what the customer agreed to alone", async () => {
    await signIn("admin", cafe);
    expect(await setMyTexts(true, "0400 000 000")).toMatchObject({ ok: false });
    expect(await setMyRestockEmails(false)).toMatchObject({ ok: false });
  });

  it.each(["sales", "driver", "customer"] as const)("isn't for a %s, even with it in their session", async (role) => {
    await signIn(role, cafe);
    expect(await openAsCustomer(cafe)).toMatchObject({ ok: false });
    expect((await getCurrentUser())!.actingFor).toBeNull();
    expect(await addToCart(cup, 1)).toMatchObject({ ok: false });
    if (role !== "customer") expect(await sentTo("/portal/list")).toMatch(/\/(admin\/pipeline|driver)$/);
  });

  it("refuses customers who can't order, and ones that aren't there", async () => {
    await signIn("admin");
    for (const id of [off, fresh, "nope", crypto.randomUUID()]) expect(await openAsCustomer(id)).toMatchObject({ ok: false });
    expect(jar.has("acting")).toBe(false);
  });

  it("stops when the customer is deleted or made inactive", async () => {
    await signIn("dispatcher", cafe);
    await state.db.update(customers).set({ active: false }).where(eq(customers.id, cafe));
    expect(await addToCart(cup, 1)).toMatchObject({ ok: false, error: "This customer is inactive." });
    await state.db.delete(customers).where(eq(customers.id, cafe));
    expect(await getCurrentCustomer()).toBeNull();
  });

  it("ends when they switch to another job or sign out", async () => {
    await signIn("admin", cafe, ["driver"]);
    jar.set("acting", cafe);
    await expect(switchRole("driver")).rejects.toThrow("to /driver");
    expect(jar.has("acting")).toBe(false);
    await expect(switchRole("admin")).rejects.toThrow("to /admin");
    expect((await getCurrentUser())!.actingFor).toBeNull();
    await expect(openAsCustomer(cafe)).rejects.toThrow("to /products");
    await expect(logout()).rejects.toThrow("to /login");
    expect([...jar.keys()]).toEqual([]);
  });
});
