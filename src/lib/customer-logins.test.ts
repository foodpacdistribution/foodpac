import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "./auth/password";
import { createCustomerLogins } from "./customer-account";
import type { DB } from "./db";
import { schema } from "./db";
import { customers, users } from "./db/schema";

vi.mock("server-only", () => ({}));

// Portal logins for all the customers at once, each with its own email and one starting password.

let db: DB;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(users).values({ email: "office@foodpac.test", name: "Office", role: "admin", passwordHash: "x" });
  const rows = await db
    .insert(customers)
    .values([
      { name: "Sushi Mica", email: "Mica@Example.com" },
      { name: "Noodle Bar", email: "orders@noodle.test; owner@noodle.test" },
      { name: "No Email Cafe", email: null },
      { name: "Bad Email Cafe", email: "call us" },
      { name: "Office Twin", email: "office@foodpac.test" },
      { name: "Shop One", email: "boss@chain.test" },
      { name: "Shop Two", email: "boss@chain.test" },
      { name: "Closed Down", email: "closed@x.test", active: false },
      { name: "Has Login", email: "has@x.test" },
    ])
    .returning({ id: customers.id, name: customers.name });
  const has = rows.find((r) => r.name === "Has Login")!;
  await db.insert(users).values({ email: "has-own@x.test", name: "Has Login", role: "customer", customerId: has.id, passwordHash: "x" });
}, 30000);

describe("createCustomerLogins", () => {
  it("shows who gets a login and who is left out, saving nothing", async () => {
    const r = await createCustomerLogins(db, { password: "", apply: false });
    expect(r.create.map((c) => [c.name, c.email])).toEqual([
      ["Noodle Bar", "orders@noodle.test"],
      ["Sushi Mica", "mica@example.com"],
    ]);
    expect(Object.fromEntries(r.skipped.map((s) => [s.name, s.reason]))).toEqual({
      "Bad Email Cafe": "no-email",
      "No Email Cafe": "no-email",
      "Office Twin": "email-used",
      "Shop One": "email-shared",
      "Shop Two": "email-shared",
    });
    expect(r.created).toBe(0);
    expect(await db.select().from(users).where(eq(users.role, "customer"))).toHaveLength(1);
  });

  it("refuses a short password", async () => {
    await expect(createCustomerLogins(db, { password: "1234", apply: true })).rejects.toThrow(/at least 8/);
  });

  it("creates the logins with the starting password, and only once", async () => {
    const r = await createCustomerLogins(db, { password: "12345678", apply: true });
    expect(r.created).toBe(2);
    expect(r.logins.map((l) => l.email).sort()).toEqual(["mica@example.com", "orders@noodle.test"]);
    const [mica] = await db.select().from(users).where(eq(users.email, "mica@example.com"));
    expect(mica.role).toBe("customer");
    expect(mica.name).toBe("Sushi Mica");
    expect(await verifyPassword("12345678", mica.passwordHash)).toBe(true);
    const again = await createCustomerLogins(db, { password: "12345678", apply: true });
    expect(again.create).toHaveLength(0);
    expect(again.created).toBe(0);
  });
});

describe("starting password", () => {
  it("marks bulk-created logins to choose their own password", async () => {
    const [mica] = await db.select().from(users).where(eq(users.email, "mica@example.com"));
    expect(mica.mustChangePassword).toBe(true);
    const [has] = await db.select().from(users).where(eq(users.email, "has-own@x.test"));
    expect(has.mustChangePassword).toBe(false);
  });
});
