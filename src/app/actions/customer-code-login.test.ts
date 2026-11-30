import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "@/lib/db";
import { customers, loginThrottle, users } from "@/lib/db/schema";

// What the office sets on the customer form is what the customer then signs in with, through the
// real sign-in action.

const state = { db: null as unknown as DB };
const cookieJar = new Map<string, string>();
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => state.db }));
vi.mock("@/lib/auth/dal", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/dal")>()), assertUser: async () => ({ id: "00000000-0000-4000-8000-000000000001", role: "admin" }) }));
vi.mock("@/lib/customer-locations", () => ({ locateCustomersLater: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: (k: string, v: string) => void cookieJar.set(k, v) }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret-1234");

const { saveCustomer } = await import("./customers");
const { login } = await import("./auth");
const { createCustomerLogins } = await import("@/lib/customer-account");

const formOf = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
/** Where signing in leads, or the refusal. */
const signIn = async (id: string, password: string) => {
  try {
    return (await login(undefined, formOf({ email: id, password }))).error;
  } catch (e) {
    return (e as Error).message;
  }
};
let boss: string;
const save = (id: string, over: Record<string, string> = {}) => saveCustomer(null, formOf({ id, name: "Noodle Boss", active: "on", approved: "on", ...over }));

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
}, 30000);

beforeEach(async () => {
  await state.db.delete(users);
  await state.db.delete(customers);
  await state.db.delete(loginThrottle);
  cookieJar.clear();
  [{ id: boss }] = await state.db
    .insert(customers)
    .values([{ name: "Noodle Boss", email: "boss@noodle.test", code: "OLD1" }, { name: "Other", email: "other@noodle.test", code: "OLD2" }])
    .returning({ id: customers.id });
});

describe("a customer code set by the office", () => {
  it("signs in a customer given their login on the form", async () => {
    expect(await save(boss, { code: "C10111", loginEmail: "boss@noodle.test", password: "noodle-2026" })).toMatchObject({ ok: true });
    for (const id of ["C10111", "c10111", " c10111 ", "boss@noodle.test"]) expect(await signIn(id, "noodle-2026")).toMatch(/^to \//);
    expect(cookieJar.size).toBeGreaterThan(0);
    expect(await signIn("OLD1", "noodle-2026")).toMatch(/Incorrect/);
  });

  it("works straight away on a login that had the starting password, once the office sets a new one", async () => {
    await createCustomerLogins(state.db, { password: "12345678", apply: true });
    await save(boss, { code: "C10111", loginEmail: "boss@noodle.test" });
    expect(await signIn("c10111", "12345678")).toMatch(/Forgot password/);
    expect(await save(boss, { code: "C10111", loginEmail: "boss@noodle.test", password: "noodle-2026" })).toMatchObject({ ok: true });
    expect(await signIn("c10111", "noodle-2026")).toMatch(/^to \//);
    expect(await signIn("c10111", "noodle-2026")).not.toMatch(/profile/);
    // The other customer's code is still closed to the starting password.
    expect(await signIn("OLD2", "12345678")).toMatch(/Incorrect/);
  });

  it("refuses the starting password itself, for a new login or an existing one", async () => {
    await createCustomerLogins(state.db, { password: "12345678", apply: true });
    expect(await save(boss, { code: "C10111", loginEmail: "boss@noodle.test", password: "12345678" })).toMatchObject({ ok: false, field: "password" });
    await state.db.delete(users).where(eq(users.customerId, boss));
    expect(await save(boss, { code: "C10111", loginEmail: "boss@noodle.test", password: "12345678" })).toMatchObject({ ok: false, field: "password" });
    expect((await state.db.select().from(customers).where(eq(customers.id, boss)))[0].code).toBe("OLD1");
  });

  it("keeps the password and sign-in when only the code changes", async () => {
    await save(boss, { code: "C10111", loginEmail: "boss@noodle.test", password: "noodle-2026" });
    await save(boss, { code: "C10222", loginEmail: "boss@noodle.test" });
    expect(await signIn("c10222", "noodle-2026")).toMatch(/^to \//);
    expect(await signIn("c10111", "noodle-2026")).toMatch(/Incorrect/);
  });

  it("says so when a password is typed without a login email, rather than losing it", async () => {
    expect(await save(boss, { code: "C10111", password: "noodle-2026" })).toMatchObject({ ok: false, field: "loginEmail" });
    expect(await state.db.select().from(users)).toHaveLength(0);
  });

  it("lets a customer in who was locked out by trying before it was set", async () => {
    await save(boss, { loginEmail: "boss@noodle.test", password: "noodle-2026" });
    for (let i = 0; i < 6; i++) await signIn("c10111", "noodle-2026");
    expect(await signIn("c10111", "noodle-2026")).toMatch(/Too many/);
    await save(boss, { code: "C10111", loginEmail: "boss@noodle.test" });
    expect(await signIn("c10111", "noodle-2026")).toMatch(/^to \//);
  });
});
