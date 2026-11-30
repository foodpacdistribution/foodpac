import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, settings, users } from "./db/schema";

const state = { db: null as unknown as DB };
vi.mock("./db", async (orig) => ({ ...(await orig<typeof import("./db")>()), getDb: async () => state.db }));
const { accountApproved, accountOpened, customerCodeChanged } = await import("./notify");

const sent: { to: string; subject: string; html: string; text: string }[] = [];
let shop: string;
let phoneOnly: string;
let noEmail: string;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
  await state.db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  [{ id: shop }, { id: phoneOnly }, { id: noEmail }] = await state.db
    .insert(customers)
    .values([{ name: "Lucky <Noodle>", email: "accounts@lucky.test" }, { name: "By Phone", email: "by@phone.test" }, { name: "No Email" }])
    .returning({ id: customers.id });
  await state.db.insert(users).values({ email: "owner@lucky.test", name: "Mei", role: "customer", customerId: shop, passwordHash: "x" });
}, 30000);
beforeEach(() => {
  sent.length = 0;
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal("fetch", vi.fn(async (_u: string, o: RequestInit) => (sent.push(JSON.parse(String(o.body))), new Response("{}", { status: 200 }))));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the customer code email", () => {
  it("gives a new account its code and how to sign in, never a password", async () => {
    await accountOpened(shop, { pending: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "owner@lucky.test", subject: expect.stringContaining("C1001") });
    expect(sent[0].text).toContain("C1001");
    expect(sent[0].text).toContain("owner@lucky.test");
    expect(sent[0].text).toContain("审核");
    expect(sent[0].html).toContain("Lucky &lt;Noodle&gt;");
    expect(sent[0].html).not.toContain("<Noodle>");
  });

  it("without a login, goes to the business and doesn't mention signing in", async () => {
    await accountOpened(phoneOnly, { pending: false });
    expect(sent[0]).toMatchObject({ to: "by@phone.test" });
    expect(sent[0].text).toContain("C1002");
    expect(sent[0].text).not.toMatch(/sign in/i);
    await accountOpened(noEmail, { pending: false });
    expect(sent).toHaveLength(1);
  });

  it("is in the approval email too", async () => {
    await accountApproved(shop);
    expect(sent[0].text).toContain("C1001");
  });

  it("tells them when the code changes, and not when it didn't", async () => {
    await customerCodeChanged(shop, "C1001");
    expect(sent).toHaveLength(0);
    await customerCodeChanged(shop, "C900");
    expect(sent[0].subject).toContain("C1001");
    expect(sent[0].text).toContain("C900");
  });

  it("doesn't say the password is the same, or that the code works, when it isn't so", async () => {
    await customerCodeChanged(shop, "OLD", { newPassword: true });
    expect(sent.at(-1)!.text).toContain("new password");
    expect(sent.at(-1)!.text).not.toContain("密码和价格不变");
    await state.db.update(users).set({ mustChangePassword: true });
    await customerCodeChanged(shop, "OLD");
    expect(sent.at(-1)!.text).toContain("请先用邮箱登录");
    expect(sent.at(-1)!.text).not.toContain("Sign in with this code or your email");
    await state.db.update(users).set({ mustChangePassword: false });
  });
});
