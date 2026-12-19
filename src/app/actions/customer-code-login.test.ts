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
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: (k: string, v: string) => void cookieJar.set(k, v), delete: (k: string) => void cookieJar.delete(k) }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`to ${to}`), { digest: `NEXT_REDIRECT;${to}` });
  },
}));
vi.stubEnv("AUTH_SECRET", "test-secret-test-secret-test-secret-1234");

const { checkCustomerCode, checkCustomerName, saveCustomer } = await import("./customers");
const { openCustomerAccount } = await import("./pipeline");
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

describe("a name another customer has", () => {
  it("is refused for a new customer or a rename, and pointed out while typing", async () => {
    for (const name of ["Other", "other", "  OTHER "]) {
      expect(await saveCustomer(null, formOf({ name, active: "on" })), name).toMatchObject({ ok: false, field: "name", error: expect.stringContaining("“Other” (OLD2)") });
      expect(await checkCustomerName(name, null)).toEqual({ ok: true, data: { code: "OLD2", name: "Other" } });
    }
    expect(await save(boss, { name: "Other" })).toMatchObject({ ok: false, field: "name" });
    expect(await checkCustomerName("noodle  boss", null)).toMatchObject({ data: { code: "OLD1" } });
    expect(await checkCustomerName("Noodle Boss", boss)).toEqual({ ok: true, data: null });
    expect(await state.db.select().from(customers)).toHaveLength(2);
  });

  it("doesn't stop customers who already share one from being edited", async () => {
    await state.db.insert(customers).values({ name: "Noodle Boss", code: "OLD3" });
    expect(await save(boss, { phone: "0400 000 000" })).toMatchObject({ ok: true });
  });
});

describe("a code another customer has", () => {
  const codes = async () => (await state.db.select().from(customers)).map((c) => c.code).sort();

  it("is refused for a new customer and an existing one, however it's written, saying whose it is", async () => {
    for (const code of ["OLD2", "old2", " Old2 ", "ＯＬＤ２"]) {
      const error = "Customer code OLD2 is already used by Other. Enter a different one.";
      expect(await save(boss, { code }), code).toMatchObject({ ok: false, field: "code", error });
      expect(await saveCustomer(null, formOf({ name: "Third", code, active: "on" })), code).toMatchObject({ ok: false, field: "code", error });
    }
    expect(await codes()).toEqual(["OLD1", "OLD2"]);
  });

  it("is pointed out while typing, but not the customer's own code or a free one", async () => {
    expect(await checkCustomerCode("old2", boss)).toEqual({ ok: true, data: { code: "OLD2", name: "Other" } });
    expect(await checkCustomerCode("old1", boss)).toEqual({ ok: true, data: null });
    expect(await checkCustomerCode("old1", null)).toMatchObject({ data: { name: "Noodle Boss" } });
    expect(await checkCustomerCode("NEW9", null)).toEqual({ ok: true, data: null });
    expect(await checkCustomerCode("", null)).toEqual({ ok: true, data: null });
    expect(await save(boss, { code: "old1" })).toMatchObject({ ok: true });
  });

  it("can't be had by two customers saved at the same moment", async () => {
    const r = await Promise.all(["A", "B"].map((n) => saveCustomer(null, formOf({ name: n, code: "C777", active: "on" }))));
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect((await codes()).filter((c) => c === "C777")).toHaveLength(1);
  });

  it("is passed over when codes are given automatically", async () => {
    const next = async () => {
      await saveCustomer(null, formOf({ name: `Auto ${Math.random()}`, active: "on" }));
      return Math.max(...(await codes()).filter((c) => /^C\d+$/.test(c)).map((c) => Number(c.slice(1))));
    };
    const n = await next();
    expect(await save(boss, { code: `c${n + 1}` })).toMatchObject({ ok: true });
    expect(await next()).toBe(n + 2);
  });
});

describe("opening an account", () => {
  const open = (over: Record<string, string>) => openCustomerAccount(null, formOf({ paymentTerms: "prepay", ...over }));
  const opened = async (over: Record<string, string>) => {
    const r = await open(over);
    if (!r.ok || !r.data) throw new Error(JSON.stringify(r));
    return r.data;
  };

  it("gives a new customer the next code, which signs them in straight away", async () => {
    const a = await opened({ name: "Brand New", loginEmail: "new@shop.test", password: "QUBpHMBVwE" });
    const b = await opened({ name: "Brand New 2", loginEmail: "new2@shop.test", password: "wXyZabcd23" });
    expect(a.code).toMatch(/^C\d+$/);
    expect(Number(b.code.slice(1))).toBeGreaterThan(Number(a.code.slice(1)));
    expect(a).toMatchObject({ codeSignIn: true, login: { email: "new@shop.test", password: "QUBpHMBVwE" } });
    for (const id of [a.code, a.code.toLowerCase(), ` ${a.code} `, "new@shop.test"]) expect(await signIn(id, "QUBpHMBVwE")).toBe("to /portal");
    expect(await signIn(b.code, "QUBpHMBVwE")).toMatch(/Incorrect/);
  });

  it("keeps the code of a customer already on the pipeline", async () => {
    const a = await opened({ id: boss, name: "Noodle Boss", loginEmail: "boss@noodle.test", password: "noodle-2026" });
    expect(a).toMatchObject({ code: "OLD1", codeSignIn: true });
    expect(await signIn("old1", "noodle-2026")).toBe("to /portal");
  });

  it("makes the code work for a login on the starting password, with the new password from the form", async () => {
    await createCustomerLogins(state.db, { password: "12345678", apply: true });
    const a = await opened({ id: boss, name: "Noodle Boss", loginEmail: "boss@noodle.test", password: "noodle-2026" });
    expect(a).toMatchObject({ codeSignIn: true, login: { password: "noodle-2026" } });
    expect(await signIn("old1", "noodle-2026")).toBe("to /portal");
    expect(await signIn("OLD2", "12345678")).toMatch(/Incorrect/);
  });

  it("says the code doesn't sign them in yet when the starting password is kept, or there's no login", async () => {
    await createCustomerLogins(state.db, { password: "12345678", apply: true });
    expect(await opened({ id: boss, name: "Noodle Boss", loginEmail: "boss@noodle.test" })).toMatchObject({ code: "OLD1", codeSignIn: false });
    const none = await opened({ name: "Orders by phone", password: "QUBpHMBVwE" });
    expect(none.code).toMatch(/^C\d+$/);
    expect(none).toMatchObject({ codeSignIn: false, login: null });
  });

  it("leaves a password the customer chose alone", async () => {
    await save(boss, { loginEmail: "boss@noodle.test", password: "their-own-1" });
    expect(await opened({ id: boss, name: "Noodle Boss", loginEmail: "boss@noodle.test" })).toMatchObject({ codeSignIn: true, login: { password: null } });
    expect(await signIn("OLD1", "their-own-1")).toBe("to /portal");
  });

  it("lets a customer in who was locked out by trying their code before the account was open", async () => {
    for (let i = 0; i < 6; i++) await signIn("OLD1", "noodle-2026");
    expect(await signIn("OLD1", "noodle-2026")).toMatch(/Too many/);
    await opened({ id: boss, name: "Noodle Boss", loginEmail: "boss@noodle.test", password: "noodle-2026" });
    expect(await signIn("OLD1", "noodle-2026")).toBe("to /portal");
  });
});
