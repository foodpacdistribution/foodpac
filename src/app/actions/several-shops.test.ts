import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "@/lib/db";
import { customerLogins, customers, loginThrottle, users, userShops } from "@/lib/db/schema";

// One owner, several shops, one login: through the real sign-in, session and permission code.

const state = { db: null as unknown as DB, staff: true };
const jar = new Map<string, string>();
vi.mock("server-only", () => ({}));
// React's cache() outside a request would keep the first answer.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => state.db }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined),
    has: (k: string) => jar.has(k),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret-1234");

const { login, chooseShop } = await import("./auth");
const { assertCustomer, getCurrentUser, requireUser } = await import("@/lib/auth/dal");
const { verifySession, SESSION_COOKIE } = await import("@/lib/auth/session");
const { createCustomerLogins, emailOwner, loginOf, loginsByShop, removeShopLogins, setCustomerLogin, shopsOf } = await import("@/lib/customer-account");
const { removeCustomer } = await import("@/lib/customers");
const { shopTag } = await import("@/lib/notify");
const { checkout } = await import("./shop");
const { checkEmail } = await import("./customers");

const formOf = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const to = async (p: Promise<unknown>) => {
  try {
    return await p;
  } catch (e) {
    return (e as Error).message;
  }
};
const signIn = async (id: string, password = "boss-pass-1", next?: string) => {
  jar.clear();
  const r = await to(login(undefined, formOf({ email: id, password, ...(next ? { next } : {}) })));
  return typeof r === "string" ? r : (r as { error: string }).error;
};
const at = async () => (await getCurrentUser())?.customerId ?? null;

let A: string;
let B: string;
let X: string;
let boss: string;
beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
}, 30000);

beforeEach(async () => {
  for (const t of [userShops, users, customers, loginThrottle]) await state.db.delete(t);
  jar.clear();
  [A, B, X] = (
    await state.db
      .insert(customers)
      .values([{ name: "Sushi A", code: "C1001", email: "boss@x.test" }, { name: "Sushi B", code: "C1002", email: "boss@x.test" }, { name: "Stranger", code: "C1003", email: "s@x.test" }])
      .returning({ id: customers.id })
  ).map((c) => c.id);
  await setCustomerLogin(state.db, A, { email: "boss@x.test", name: "Amy", password: "boss-pass-1" });
  await setCustomerLogin(state.db, X, { email: "s@x.test", name: "Sam", password: "stranger-1" });
  boss = (await loginOf(state.db, A))!.id;
});
const join = (shop = B) => setCustomerLogin(state.db, shop, { email: "boss@x.test", name: "", attach: true });

describe("adding a shop to its owner's login", () => {
  it("is asked about, not done by itself, and keeps the owner's password", async () => {
    await expect(setCustomerLogin(state.db, B, { email: "Boss@x.test", name: "Amy", password: "another-1" })).rejects.toThrow(/Sushi A \(C1001\).+Same owner/);
    expect(await emailOwner(state.db, "boss@x.test", B)).toMatchObject({ kind: "customer", name: "Amy", shops: [{ code: "C1001" }] });
    expect(await setCustomerLogin(state.db, B, { email: "boss@x.test", name: "", password: "ignored-1", attach: true })).toEqual({ created: false, attached: true });
    expect((await shopsOf(state.db, boss)).map((s) => s.code)).toEqual(["C1001", "C1002"]);
    expect(await emailOwner(state.db, "boss@x.test", B)).toBeNull();
    expect(await signIn("C1002")).toBe("to /portal");
    expect(await signIn("C1002", "ignored-1")).toMatch(/Incorrect/);
  });

  it("isn't for a staff email, or a shop with a login of its own", async () => {
    await state.db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" });
    await expect(setCustomerLogin(state.db, B, { email: "office@x.test", name: "", attach: true })).rejects.toThrow(/another login/);
    await expect(join(X)).rejects.toThrow(/remove this shop's own login first/);
  });

  it("counts as having a login everywhere", async () => {
    await join();
    const all = await loginsByShop(state.db);
    expect(all.get(B)).toMatchObject({ email: "boss@x.test", otherShops: [{ code: "C1001" }], alsoLogins: [] });
    expect((await createCustomerLogins(state.db, { password: "", apply: false })).create).toEqual([]);
    expect(await shopTag(state.db, B)).toBe(" · Sushi B (C1002)");
    expect(await shopTag(state.db, X)).toBe("");
  });
});

describe("an email typed on the customer form", () => {
  it("says whose login it is and whose contact email, to staff only", async () => {
    await state.db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" });
    await signIn("boss@x.test");
    expect(await checkEmail("boss@x.test", null)).toMatchObject({ ok: false });
    const [staff] = await state.db.select().from(users).where(eq(users.email, "office@x.test"));
    const { renewSession } = await import("@/lib/auth/dal");
    await renewSession(staff, "admin");
    expect(await checkEmail(" Boss@x.test ", B)).toMatchObject({ ok: true, data: { owner: { kind: "customer", name: "Amy", shops: [{ code: "C1001" }] }, contactOf: [{ code: "C1001" }] } });
    expect(await checkEmail("boss@x.test", null)).toMatchObject({ data: { contactOf: [{ code: "C1001" }, { code: "C1002" }] } });
    expect(await checkEmail("nobody@x.test", null)).toEqual({ ok: true, data: { owner: null, contactOf: [] } });
  });
});

describe("signing in", () => {
  it("with one shop is as before", async () => {
    expect(await signIn("boss@x.test")).toBe("to /portal");
    expect(await at()).toBe(A);
  });

  it("with the email asks which shop, and nothing can be done until then", async () => {
    await join();
    expect(await signIn("boss@x.test")).toBe("to /choose-shop");
    expect((await verifySession(jar.get(SESSION_COOKIE)))?.pick).toBe(true);
    expect(await getCurrentUser()).toMatchObject({ customerId: null, mustChooseShop: true });
    expect(await to(requireUser(["customer"]))).toBe("to /choose-shop");
    await expect(assertCustomer()).rejects.toThrow(/Choose which shop/);
    expect(await to(chooseShop(B, ""))).toBe("to /portal");
    expect((await assertCustomer()).customer.id).toBe(B);
    expect(jar.get("shop")).toBe(B);
  });

  it("keeps the page they were going to", async () => {
    await join();
    expect(await signIn("boss@x.test", "boss-pass-1", "/cart")).toBe("to /choose-shop?next=%2Fcart");
    expect(await to(chooseShop(A, "/cart"))).toBe("to /cart");
    expect(await to(chooseShop(A, "//evil.test"))).toBe("to /portal");
  });

  it("with a code goes straight to that shop", async () => {
    await join();
    expect(await signIn("c1001")).toBe("to /portal");
    expect(await at()).toBe(A);
    expect(await signIn("c1002")).toBe("to /portal");
    expect(await at()).toBe(B);
    expect(await signIn("c1003")).toMatch(/Incorrect/);
  });

  it("still holds back the codes on a starting password", async () => {
    await state.db.update(users).set({ mustChangePassword: true }).where(eq(users.id, boss));
    await join();
    expect(await signIn("c1002")).toMatch(/Incorrect/);
    expect(await signIn("boss@x.test")).toBe("to /choose-shop");
    expect(await to(chooseShop(B, "/cart"))).toBe("to /portal/profile");
  });

  it("is asked again when a shop was added since, and can't go to someone else's", async () => {
    await signIn("boss@x.test");
    await join();
    expect(await getCurrentUser()).toMatchObject({ customerId: null, mustChooseShop: true });
    expect(await to(chooseShop(X, ""))).toBe("to /choose-shop");
    expect(await at()).toBeNull();
  });
});

describe("switching and losing shops", () => {
  it("won't place an order from a page opened for the other shop", async () => {
    await join();
    await signIn("c1002");
    const r = await checkout(undefined, formOf({ idempotencyKey: "k", shop: A, recipient: "Amy", address: "1 St", method: "invoice" }));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("now ordering for Sushi B") });
  });

  it("a shop taken off the login stops opening at once; the owner keeps the others", async () => {
    await join();
    await signIn("c1002");
    await removeShopLogins(state.db, B);
    expect(await at()).toBe(A);
    expect(await loginOf(state.db, B)).toBeUndefined();
    expect(await signIn("c1002")).toMatch(/Incorrect/);
    expect(await signIn("boss@x.test")).toBe("to /portal");
  });

  it("taking off the first shop leaves the login on the second", async () => {
    await join();
    await removeShopLogins(state.db, A);
    expect((await shopsOf(state.db, boss)).map((s) => s.code)).toEqual(["C1002"]);
    expect(await state.db.select().from(userShops)).toEqual([]);
    expect(await signIn("c1002")).toBe("to /portal");
    // The last one goes: so does the login.
    await removeShopLogins(state.db, B);
    expect(await state.db.select().from(users).where(eq(users.id, boss))).toEqual([]);
  });

  it("deleting a shop keeps its owner's login for the rest", async () => {
    await join();
    await removeCustomer(state.db, A);
    expect((await shopsOf(state.db, boss)).map((s) => s.code)).toEqual(["C1002"]);
    await removeCustomer(state.db, X);
    expect(await state.db.select().from(users).where(eq(users.email, "s@x.test"))).toEqual([]);
  });
});

describe("a shared login's email", () => {
  it("changes only when it's said who for", async () => {
    await join();
    await expect(setCustomerLogin(state.db, B, { email: "new@x.test", name: "N" })).rejects.toThrow(/this shop only or for all/);
    await setCustomerLogin(state.db, B, { email: "new@x.test", name: "Amy", scope: "all" });
    expect((await loginOf(state.db, A))!.email).toBe("new@x.test");
  });

  it("or a manager gets a login for the one shop, beside the owner's", async () => {
    await join();
    await expect(setCustomerLogin(state.db, B, { email: "mgr@x.test", name: "Mia", scope: "own" })).rejects.toThrow(/password/);
    await setCustomerLogin(state.db, B, { email: "mgr@x.test", name: "Mia", password: "manager-1", scope: "own" });
    expect(await signIn("mgr@x.test", "manager-1")).toBe("to /portal");
    expect(await at()).toBe(B);
    expect(await signIn("c1001", "manager-1")).toMatch(/Incorrect/);
    expect(await signIn("c1002", "manager-1")).toBe("to /portal");
    expect(await signIn("c1002")).toBe("to /portal");
    expect((await loginsByShop(state.db)).get(B)).toMatchObject({ email: "mgr@x.test", alsoLogins: [{ email: "boss@x.test" }] });
    // The manager leaves: the owner stays.
    await removeShopLogins(state.db, B, "mgr@x.test");
    expect((await loginOf(state.db, B))!.email).toBe("boss@x.test");
    expect(await state.db.select().from(customerLogins).where(eq(customerLogins.userId, boss))).toHaveLength(2);
  });
});
