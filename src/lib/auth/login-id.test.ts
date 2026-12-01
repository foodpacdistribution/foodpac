import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { type DB, schema } from "../db";
import { customers, users } from "../db/schema";
import { findLogin, loginId, loginsByCode } from "./login-id";
import { hashPassword } from "./password";

let db: DB;
let shop: string;
const sign = async (id: string, password: string) => (await findLogin(db, loginId(id), password))?.user.email ?? null;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  const add = async (name: string, email: string, password: string, over: Partial<typeof users.$inferInsert> = {}, code?: string) => {
    const [c] = await db.insert(customers).values({ name, ...(code ? { code } : {}) }).returning();
    await db.insert(users).values({ email, name, role: "customer", customerId: c.id, passwordHash: await hashPassword(password), ...over });
    return c;
  };
  const c = await add("Lucky Noodle", "lucky@x.test", "their-own-pass");
  shop = c.id;
  expect(c.code).toBe("C1001");
  await add("New Shop", "new@x.test", "12345678", { mustChangePassword: true }); // C1002
  await add("Old System", "old@x.test", "old-system-pass", {}, "Sushi Paradise (Fortitude Valley)");
  await db.insert(users).values({ email: "boss@x.test", name: "Boss", role: "admin", passwordHash: await hashPassword("boss-password") });
}, 30000);

describe("signing in", () => {
  it("works with the email or the customer code, however it's typed", async () => {
    for (const id of ["lucky@x.test", " LUCKY@X.test ", "C1001", "c1001", " C1001 "]) expect(await sign(id, "their-own-pass")).toBe("lucky@x.test");
    expect(await sign("sushi  paradise (fortitude valley)", "old-system-pass")).toBe("old@x.test");
  });

  it("refuses a wrong password, an unknown code and someone else's code", async () => {
    expect(await sign("C1001", "wrong")).toBeNull();
    expect(await sign("C9999", "their-own-pass")).toBeNull();
    expect(await sign("Sushi Paradise (Fortitude Valley)", "their-own-pass")).toBeNull();
    for (const id of ["", "%", "C100_", "' or 1=1 --"]) expect(await sign(id, "their-own-pass")).toBeNull();
  });

  it("doesn't take a code with the starting password from the office, only once they've chosen their own", async () => {
    expect(await sign("C1002", "12345678")).toBeNull();
    expect(await sign("new@x.test", "12345678")).toBe("new@x.test");
    await db.update(users).set({ mustChangePassword: false, passwordHash: await hashPassword("now-my-own") }).where(eq(users.email, "new@x.test"));
    expect(await sign("C1002", "now-my-own")).toBe("new@x.test");
  });

  it("follows the shop when its code or owner changes", async () => {
    await db.update(customers).set({ code: "C2000" }).where(eq(customers.id, shop));
    expect(await sign("C1001", "their-own-pass")).toBeNull();
    expect(await sign("C2000", "their-own-pass")).toBe("lucky@x.test");
    await db.update(users).set({ email: "newowner@x.test", passwordHash: await hashPassword("new-owner-pass") }).where(eq(users.customerId, shop));
    expect(await sign("C2000", "their-own-pass")).toBeNull();
    expect(await sign("c2000", "new-owner-pass")).toBe("newowner@x.test");
  });

  it("never finds staff by code", async () => {
    await db.update(users).set({ customerId: shop }).where(eq(users.email, "boss@x.test"));
    expect(await sign("C2000", "boss-password")).toBeNull();
    expect((await loginsByCode(db, "c2000")).map((l) => l.user.email)).toEqual(["newowner@x.test"]);
  });
});
