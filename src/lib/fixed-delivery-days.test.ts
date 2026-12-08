import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "@/lib/db";
import { customers, salesOrderItems, salesOrders, settings } from "@/lib/db/schema";

// Customers with fixed delivery days (e.g. every Friday), and order emails that leave the day out.

const state = { db: null as unknown as DB, sent: [] as { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: Buffer }[] }[] };
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => state.db }));
vi.mock("./email", async (orig) => ({
  ...(await orig<typeof import("./email")>()),
  sendEmail: async (m: (typeof state.sent)[number]) => (state.sent.push(m), true),
  officeEmail: () => "office@x.test",
}));

const { daysFor, deliveryDates } = await import("./shop");
const { orderConfirmed } = await import("./notify");

const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

describe("fixed delivery days", () => {
  const shop = { timezone: "Australia/Brisbane", orderCutoffMin: 8 * 60, deliveryDays: [1, 2, 3, 4, 5] };
  // Wednesday 2 Dec 2026, 10am in Brisbane (after the cut-off).
  const now = new Date("2026-12-02T00:00:00Z");

  it("puts a Friday customer on Fridays only", () => {
    const days = deliveryDates(daysFor(shop, { deliveryDays: [5] }), 3, now);
    expect(days).toEqual(["2026-12-04", "2026-12-11", "2026-12-18"]);
  });

  it("can be a day the shop doesn't usually run", () => {
    expect(deliveryDates(daysFor(shop, { deliveryDays: [6] }), 1, now)).toEqual(["2026-12-05"]);
    expect(weekday(deliveryDates(daysFor(shop, { deliveryDays: [6] }), 1, now)[0])).toBe(6);
  });

  it("leaves everyone else on the shop's next day", () => {
    expect(deliveryDates(daysFor(shop, { deliveryDays: [] }), 1, now)).toEqual(["2026-12-03"]);
    expect(deliveryDates(daysFor(shop, null), 1, now)).toEqual(["2026-12-03"]);
    // Nonsense in the column is ignored rather than trusted.
    expect(deliveryDates(daysFor(shop, { deliveryDays: [0, 9] }), 1, now)).toEqual(["2026-12-03"]);
  });
});

describe("order confirmation email", () => {
  let orderId: string;
  beforeAll(async () => {
    const lite = drizzle(new PGlite(), { schema });
    await migrate(lite, { migrationsFolder: "drizzle" });
    state.db = lite as unknown as DB;
    await state.db.insert(settings).values({ id: 1 });
    const [c] = await state.db.insert(customers).values({ name: "Noodle Boss", email: "boss@x.test", deliveryDays: [5] }).returning();
    const [so] = await state.db
      .insert(salesOrders)
      .values({ number: "FP-20001", customerId: c.id, paymentMethod: "invoice", status: "confirmed", subtotalCents: 1000, deliveryFeeCents: 0, gstCents: 0, totalCents: 1000, deliveryDate: "2026-12-04", windowStartMin: 9 * 60, windowEndMin: 12 * 60, recipient: "Mei", address: "1 Main St", idempotencyKey: "k1" })
      .returning();
    orderId = so.id;
    await state.db.insert(salesOrderItems).values({ salesOrderId: so.id, sku: "CUP8", name: "Cup 8 oz", packSize: "", unit: "each", unitPriceCents: 1000, qty: 1, gst: false, lineCents: 1000 });
  }, 30000);

  it("goes without the invoice (staff email that themselves) and leaves the delivery day out", async () => {
    await orderConfirmed(orderId, { office: true });
    const [mine, office] = state.sent;
    expect(mine.to).toBe("boss@x.test");
    expect(mine.subject).toBe("Order FP-20001 confirmed");
    expect(mine.attachments).toBeUndefined();
    expect(mine.html).not.toMatch(/attached/);
    expect(office.to).toBe("office@x.test");
    expect(office.attachments).toBeUndefined();
    for (const m of [mine, office]) {
      for (const body of [m.html, m.text, m.subject]) expect(body).not.toMatch(/Dec|Friday|2026-12-04/);
      // The time of day they asked for is still there.
      expect(m.text).toContain("Delivery time: 9:00am–12:00pm");
    }
  }, 30000);

  it("tells a customer who must pay first how to pay, and the office that it's waiting", async () => {
    state.sent.length = 0;
    await orderConfirmed(orderId, { office: true, awaitingPayment: true });
    const [mine, office] = state.sent;
    expect(mine.subject).toBe("Order FP-20001 received: awaiting payment");
    expect(mine.text).toMatch(/Please pay by bank transfer/);
    expect(office.subject).toMatch(/\(awaiting payment\)$/);
  }, 30000);
});
