import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, products, salesOrders, settings, users } from "./db/schema";
import { finaliseInvoice } from "./invoices";
import { customersOverdue, reminderDue, sendOverdueReminders } from "./overdue";
import { createStaffOrder } from "./staff-orders";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));

// Account customers with invoices past their due date are reminded, then once a week.

let db: DB;
let staff: string;
let cups: string;
let key = 0;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, bankDetails: "BSB 123-456 Acc 7890" }).onConflictDoNothing();
  [{ id: staff }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 4000, stock: 1000 }).returning({ id: products.id });
}, 30000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const customer = async (name: string, email: string | null) => (await db.insert(customers).values({ name, email, paymentTerms: "net14" }).returning())[0];
/** A final invoice for `customerId`, due on `dueDate`. */
const invoice = async (customerId: string, dueDate: string) => {
  const so = await createStaffOrder(
    db,
    staff,
    { deliveryDate: "2026-01-12", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0, customerId, lines: [{ productId: cups, qty: 2, unitPriceCents: 1000 }], method: "invoice", idempotencyKey: `k${++key}` },
    "2026-01-10",
  );
  await finaliseInvoice(db, so.id, new Date("2026-01-12T00:00:00Z"));
  await db.update(salesOrders).set({ dueDate }).where(eq(salesOrders.id, so.id));
  return so;
};
const emailsSent = () => {
  const sent: { to: string; subject: string; text: string }[] = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("OFFICE_EMAIL", "office@foodpac.test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      sent.push({ to: String(b.to), subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: "e1" }), { status: 200 });
    }),
  );
  return sent;
};

describe("reminderDue", () => {
  it("is due when never reminded, then a week after the last one", () => {
    expect(reminderDue(null, "2026-11-27")).toBe(true);
    expect(reminderDue("2026-11-21", "2026-11-27")).toBe(false);
    expect(reminderDue("2026-11-20", "2026-11-27")).toBe(true);
  });
});

describe("overdue reminders", () => {
  it("emails customers with overdue invoices once a week, and the office a list", async () => {
    const late = await customer("Late Cafe", "accounts@late.test");
    const fine = await customer("On Time Cafe", "accounts@ontime.test");
    const noEmail = await customer("No Email Cafe", null);
    await invoice(late.id, "2020-01-01");
    await invoice(late.id, "2099-01-01");
    await invoice(fine.id, "2099-01-01");
    await invoice(noEmail.id, "2020-01-01");

    const today = new Date().toISOString().slice(0, 10);
    expect((await customersOverdue(db, today)).map((c) => c.name).sort()).toEqual(["Late Cafe", "No Email Cafe"]);

    // Switched off: nothing.
    let sent = emailsSent();
    expect(await sendOverdueReminders(db)).toEqual({ sent: 0, due: 0 });
    expect(sent).toHaveLength(0);

    await db.update(settings).set({ overdueReminders: true }).where(eq(settings.id, 1));
    sent = emailsSent();
    expect(await sendOverdueReminders(db)).toEqual({ sent: 1, due: 2 });
    const toLate = sent.find((e) => e.to === "accounts@late.test")!;
    expect(toLate.subject).toBe("Payment reminder: $22.00 overdue");
    expect(toLate.text).toContain("(overdue)");
    expect(toLate.text).toContain("BSB 123-456");
    const office = sent.find((e) => e.to === "office@foodpac.test")!;
    expect(office.subject).toBe("Overdue reminders: 1 sent, 1 not sent");
    expect(office.text).toContain("NOT SENT No Email Cafe: no email address");
    expect(sent.some((e) => e.to === "accounts@ontime.test")).toBe(false);

    // The same morning again (or any day this week): not again.
    sent = emailsSent();
    expect((await sendOverdueReminders(db)).sent).toBe(0);
    expect(sent.some((e) => e.to === "accounts@late.test")).toBe(false);
  });
});
