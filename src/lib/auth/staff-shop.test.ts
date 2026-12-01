import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "../db";
import { cartItems, customerLogins, customers, products, type Role, salesOrders, settings, users } from "../db/schema";

// An admin ordering on the website: a shop account of their own, made when they first use it.

const state = { db: null as unknown as DB };
const jar = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("../db", async (orig) => ({ ...(await orig<typeof import("../db")>()), getDb: async () => state.db }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ after: () => {} }));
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
vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_x");
vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "cs_1", client_secret: "secret" })));

const { getCurrentCustomer, getCurrentUser, requireShopper } = await import("./dal");
const { passwordStamp } = await import("./password");
const { SESSION_COOKIE, signSession } = await import("./session");
const { addToCart, checkout, startCardPayment } = await import("@/app/actions/shop");
const { allowedMethods } = await import("../shop");
const { removeCustomer } = await import("../customers");

const signIn = async (role: Role) => {
  const [u] = await state.db.insert(users).values({ email: `${role}@x.test`, name: "Foodpac Admin", role, passwordHash: "salt:hash" }).returning();
  jar.set(SESSION_COOKIE, await signSession({ sub: u.id, role, name: u.name, driverId: null, stamp: passwordStamp("salt:hash") }));
  return u;
};
let cup: string;
beforeEach(async () => {
  jar.clear();
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
  await state.db.insert(settings).values({ id: 1, deliveryFeeCents: 0, minOrderCents: 0 }).onConflictDoNothing();
  [{ id: cup }] = await state.db.insert(products).values({ sku: "CUP", name: "Cups", category: "Cups & lids", unit: "carton", priceCents: 1000, stock: 8 }).returning();
}, 30000);

describe("an admin's own shop account", () => {
  it("lets them look around without making anything", async () => {
    const u = await signIn("admin");
    const r = await getCurrentCustomer();
    expect(r!.customer).toMatchObject({ id: u.id, name: "Foodpac Admin (staff)", approved: true, active: true, paymentTerms: "prepay", creditLimitCents: null, createdAt: expect.any(Date) });
    // Every column a real customer has, so no page meets a missing one.
    const [real] = await state.db.insert(customers).values({ name: "Real" }).returning();
    expect(Object.keys(r!.customer).sort()).toEqual(Object.keys(real).sort());
    for (const k of Object.keys(real) as (keyof typeof real)[]) if (!["id", "name", "code", "email", "createdAt", "salesStage", "salesStageAt", "restockEmails", "approvedAt"].includes(k)) expect([k, r!.customer[k]]).toEqual([k, real[k]]);
    expect(await state.db.select().from(customers)).toHaveLength(1);
    expect((await requireShopper()).customerId).toBe(u.id);
  });

  it("is made with the first thing in the cart, and pays like any customer's", async () => {
    const u = await signIn("admin");
    expect(await addToCart(cup, 2)).toMatchObject({ ok: true });
    const [c] = await state.db.select().from(customers);
    expect(c).toMatchObject({ id: u.id, name: "Foodpac Admin (staff)", code: "C1001", email: "admin@x.test" });
    expect(await state.db.select().from(cartItems)).toMatchObject([{ customerId: u.id, qty: 2 }]);
    expect(allowedMethods(c, true)).toEqual(expect.arrayContaining(["card", "bank_transfer"]));
    expect(await startCardPayment(false)).toMatchObject({ ok: true, data: { amountCents: 2200 } });
    const f = new FormData();
    for (const [k, v] of Object.entries({ idempotencyKey: "k", shop: u.id, method: "bank_transfer", recipient: "Amy", address: "1 Test St" })) f.set(k, v);
    await expect(checkout(undefined, f)).rejects.toThrow(/^to \/checkout\/done\?order=/);
    expect(await state.db.select().from(salesOrders)).toMatchObject([{ customerId: u.id, userId: u.id, totalCents: 2200, paymentMethod: "bank_transfer", paymentStatus: "unpaid" }]);
  });

  it("is no login, and deleting it leaves the admin's own alone", async () => {
    const u = await signIn("admin");
    await addToCart(cup, 1);
    expect(await state.db.select().from(customerLogins)).toEqual([]);
    await removeCustomer(state.db, u.id);
    expect(await state.db.select().from(users).where(eq(users.id, u.id))).toHaveLength(1);
    expect((await getCurrentUser())?.role).toBe("admin");
    expect(await addToCart(cup, 1)).toMatchObject({ ok: true });
  });

  it("stops when the office makes it inactive", async () => {
    const u = await signIn("admin");
    await addToCart(cup, 1);
    await state.db.update(customers).set({ active: false }).where(eq(customers.id, u.id));
    expect(await addToCart(cup, 1)).toMatchObject({ ok: false });
  });

  it.each(["dispatcher", "sales", "driver"] as const)("isn't for a %s", async (role) => {
    await signIn(role);
    expect(await getCurrentCustomer()).toBeNull();
    expect(await addToCart(cup, 1)).toMatchObject({ ok: false });
    expect(await state.db.select().from(customers)).toEqual([]);
    await expect(requireShopper()).rejects.toThrow(/^to /);
  });
});
