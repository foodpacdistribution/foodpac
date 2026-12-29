import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { splitBackOrder } from "./back-orders";
import { changeMyOrder, orderVersion } from "./customer-order-edit";
import { returnableOrderLines } from "./customer-returns";
import type { DB } from "./db";
import { schema } from "./db";
import { cartItems, customers, products, salesOrderItems, salesOrders, settings, users } from "./db/schema";
import { translate } from "./i18n";
import * as zh from "./i18n/zh";
import { gstFor, orderTotals, promoDiscount } from "./order-totals";
import { getSettings } from "./planning";
import { productsSold } from "./product-sales";
import { checkPromo, createPromo, deletePromo, listPromos, type PromoInput, updatePromo } from "./promo-codes";
import { cancelOrder, type Checkout, deliveryDates, placeOrder, quote } from "./shop";
import { updateStaffOrder } from "./staff-orders";
import { todayIn } from "./time";
import { xeroWaiting } from "./xero";

vi.mock("next/server", () => ({ after: () => {} }));

const TZ = "Australia/Brisbane";
const today = todayIn(TZ);

let db: DB;
let admin: string;
let cups: string; // $50, GST
let rice: string; // $20, GST free
let key = 0;

const any: PromoInput = { percentBp: 1000, amountCents: null, minSubtotalCents: 0, startsOn: null, endsOn: null, maxUses: null, oncePerCustomer: false, customerId: null, note: null };
const promo = (over: Partial<PromoInput> = {}, code = `CODE${++key}`) => createPromo(db, admin, code, { ...any, ...over });
const shop = async (over: Partial<typeof customers.$inferInsert> = {}) => (await db.insert(customers).values({ name: `Shop ${++key}`, paymentTerms: "net14", ...over }).returning())[0];
const get = async (id: string) => (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0];
const itemsOf = (id: string) => db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, id));

async function place(c: typeof customers.$inferSelect, cart: [string, number][], over: Partial<Checkout> = {}) {
  await db.delete(cartItems).where(eq(cartItems.customerId, c.id));
  await db.insert(cartItems).values(cart.map(([productId, qty]) => ({ customerId: c.id, productId, qty })));
  const s = await getSettings(db);
  return placeOrder(db, c, admin, { idempotencyKey: `k${++key}`, method: "invoice", deliveryDate: deliveryDates(s)[0], recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, ...over }, s, true);
}
const edit = (so: typeof salesOrders.$inferSelect, lines: { productId: string; qty: number; unitPriceCents: number }[]) =>
  updateStaffOrder(db, so.id, { deliveryDate: so.deliveryDate, recipient: "Mei", phone: null, address: so.address, instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: so.deliveryFeeCents, lines }, today);

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, timezone: TZ, deliveryDays: [1, 2, 3, 4, 5, 6, 7], minOrderCents: 0, deliveryFeeCents: 1500, freeDeliveryOverCents: 30000 });
  [{ id: admin }] = await db.insert(users).values({ email: "a@x.test", name: "Admin", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP", name: "Cups", priceCents: 5000, stock: 10000, gst: true }).returning({ id: products.id });
  [{ id: rice }] = await db.insert(products).values({ sku: "RICE", name: "Rice", priceCents: 2000, stock: 10000, gst: false }).returning({ id: products.id });
}, 30000);

describe("what a code takes off", () => {
  it("is a percentage or an amount, never more than the goods", () => {
    expect(promoDiscount({ percentBp: 1250, amountCents: null }, 9999)).toBe(1250);
    expect(promoDiscount({ percentBp: null, amountCents: 2000 }, 9999)).toBe(2000);
    expect(promoDiscount({ percentBp: null, amountCents: 2000 }, 1500)).toBe(1500);
  });
  it("comes off before GST, shared between goods with GST and without", () => {
    // $100 taxable and $100 free, $20 off: $10 of it off the taxable half; delivery $15 is taxed in full.
    expect(gstFor({ subtotalCents: 20000, taxableCents: 10000, discountCents: 2000, deliveryFeeCents: 1500 })).toBe(1050);
    expect(orderTotals([{ qty: 1, unitPriceCents: 10000, gst: true }, { qty: 1, unitPriceCents: 10000, gst: false }], 1500, 2000)).toEqual({ subtotalCents: 20000, discountCents: 2000, deliveryFeeCents: 1500, gstCents: 1050, totalCents: 20550 });
  });
  it("leaves free delivery to the goods' own value", async () => {
    const q = quote([{ lineCents: 30000, gst: true }], await getSettings(db), { promo: { percentBp: 5000, amountCents: null } });
    expect(q).toMatchObject({ discountCents: 15000, deliveryFeeCents: 0, gstCents: 1500, totalCents: 16500 });
  });
});

describe("making codes", () => {
  it("keeps them in capitals, one of each, and refuses nonsense", async () => {
    expect((await promo({}, " summer 10 ")).code).toBe("SUMMER10");
    await expect(promo({}, "Summer10")).rejects.toThrow("already exists");
    await expect(promo({}, "A!")).rejects.toThrow("3 to 30");
    await expect(promo({ percentBp: 10001 })).rejects.toThrow("at most 100");
    await expect(promo({ percentBp: NaN })).rejects.toThrow("at most 100");
    await expect(promo({ percentBp: null, amountCents: 0 })).rejects.toThrow("how much");
    await expect(promo({ amountCents: 500 })).rejects.toThrow("percentage or an amount");
    await expect(promo({ startsOn: "2026-12-10", endsOn: "2026-12-09" })).rejects.toThrow("last day");
    await expect(promo({ maxUses: 1.5 })).rejects.toThrow("whole number");
  });
});

describe("who can use a code, and when", () => {
  it("works from its first day to the end of its last", async () => {
    const c = await shop();
    const p = await promo({ startsOn: "2026-12-10", endsOn: "2026-12-20" });
    await expect(checkPromo(db, c, p.code, 100, "2026-12-09")).rejects.toThrow("starts on");
    expect((await checkPromo(db, c, p.code.toLowerCase(), 100, "2026-12-10")).id).toBe(p.id);
    expect((await checkPromo(db, c, p.code, 100, "2026-12-20")).id).toBe(p.id);
    await expect(checkPromo(db, c, p.code, 100, "2026-12-21")).rejects.toThrow("has ended");
  });
  it("gives an unknown code, one switched off and another customer's the same answer", async () => {
    const c = await shop();
    const theirs = await promo({ customerId: (await shop()).id });
    const offNow = await promo();
    await db.update(schema.promoCodes).set({ active: false }).where(eq(schema.promoCodes.id, offNow.id));
    for (const code of ["NOPE", theirs.code, offNow.code]) await expect(checkPromo(db, c, code, 100, today)).rejects.toThrow("This promo code isn't valid.");
  });
  it("needs its minimum order", async () => {
    const c = await shop();
    const p = await promo({ minSubtotalCents: 10000 });
    await expect(place(c, [[cups, 1]], { promoCode: p.code })).rejects.toThrow("at least $100.00 before GST");
    expect(await itemsOf((await place(c, [[cups, 2]], { promoCode: p.code })).id)).toHaveLength(1);
  });
  it("is used once per customer, and can be used again if that order is cancelled", async () => {
    const [a, b] = [await shop(), await shop()];
    const p = await promo({ oncePerCustomer: true, maxUses: 2 });
    const first = await place(a, [[cups, 1]], { promoCode: p.code });
    await expect(place(a, [[cups, 1]], { promoCode: p.code })).rejects.toThrow("already used");
    await place(b, [[cups, 1]], { promoCode: p.code });
    await expect(place(await shop(), [[cups, 1]], { promoCode: p.code })).rejects.toThrow("fully used");
    await cancelOrder(db, first.id);
    expect(await place(a, [[cups, 1]], { promoCode: p.code })).toMatchObject({ promoCode: p.code });
  });
});

describe("an order with a code", () => {
  it("is charged less, with GST on what's really paid", async () => {
    const p = await promo();
    const so = await place(await shop(), [[cups, 2], [rice, 5]], { promoCode: p.code.toLowerCase() });
    // $200 of goods, half with GST: $20 off, delivery $15, GST on $90 + $15.
    expect(so).toMatchObject({ subtotalCents: 20000, discountCents: 2000, promoCodeId: p.id, promoCode: p.code, promoPercentBp: 1000, deliveryFeeCents: 1500, gstCents: 1050, totalCents: 20550, paymentStatus: "unpaid" });
  });
  it("isn't placed at all when the code doesn't work or the price shown was different", async () => {
    const c = await shop();
    await expect(place(c, [[cups, 1]], { promoCode: "WRONG" })).rejects.toThrow("isn't valid");
    const p = await promo();
    await expect(place(c, [[cups, 1]], { promoCode: p.code, method: "card", expectToPayCents: 7150 })).rejects.toThrow("total has changed");
    expect(await place(c, [[cups, 1]], { promoCode: p.code, method: "card", expectToPayCents: 6600 })).toMatchObject({ status: "pending", totalCents: 6600 });
  });
  it("that takes everything off is paid and confirmed, even for one who must pay first", async () => {
    const p = await promo({ percentBp: 10000 });
    const so = await place(await shop({ mustPayFirst: true }), [[cups, 6]], { promoCode: p.code, method: "card" });
    expect(so).toMatchObject({ totalCents: 0, status: "confirmed", paymentStatus: "paid", paymentMethod: "bank_transfer" });
    expect(so.deliveryOrderId).toBeTruthy();
  });
  it("keeps the percentage when staff change its goods, and the amount when it's an amount", async () => {
    const pct = await place(await shop(), [[cups, 1]], { promoCode: (await promo()).code });
    await edit(pct, [{ productId: cups, qty: 3, unitPriceCents: 5000 }]);
    expect(await get(pct.id)).toMatchObject({ subtotalCents: 15000, discountCents: 1500, gstCents: 1500, totalCents: 16500 });
    const amt = await place(await shop(), [[cups, 1]], { promoCode: (await promo({ percentBp: null, amountCents: 2000 })).code });
    await edit(amt, [{ productId: cups, qty: 3, unitPriceCents: 5000 }]);
    expect(await get(amt.id)).toMatchObject({ discountCents: 2000, totalCents: 15000 - 2000 + 1500 + 1450 });
  });
  it("owes again when goods are added after a code had paid for it all", async () => {
    const p = await promo({ percentBp: null, amountCents: 30000 });
    const so = await place(await shop(), [[cups, 6]], { promoCode: p.code });
    expect(so).toMatchObject({ totalCents: 0, paymentStatus: "paid" });
    await edit(so, [{ productId: cups, qty: 7, unitPriceCents: 5000 }]);
    expect(await get(so.id)).toMatchObject({ totalCents: 5500, paymentStatus: "unpaid", paidAt: null });
  });
  it("can't be taken under the code's minimum by the customer", async () => {
    const c = await shop();
    const so = await place(c, [[cups, 4]], { promoCode: (await promo({ minSubtotalCents: 15000 })).code });
    const change = async (qty: number) => changeMyOrder(db, c, admin, so.id, { lines: [{ productId: cups, qty, byCarton: false }], seen: orderVersion(await get(so.id), await itemsOf(so.id)) }, await getSettings(db));
    await expect(change(2)).rejects.toThrow("Your promo code needs at least $150.00");
    await change(3);
    expect(await get(so.id)).toMatchObject({ discountCents: 1500 });
  });
  it("shares the discount with a back order, and that's still one use", async () => {
    const p = await promo({ percentBp: null, amountCents: 1001, maxUses: 2 });
    const so = await place(await shop(), [[cups, 3]], { promoCode: p.code });
    const [line] = await itemsOf(so.id);
    const back = await splitBackOrder(db, so.id, admin, [{ itemId: line.id, qty: 1 }]);
    const kept = await get(so.id);
    expect([kept.discountCents, back.discountCents]).toEqual([667, 334]);
    expect(kept.totalCents + back.totalCents).toBe(so.totalCents);
    expect((await listPromos(db)).find((r) => r.promo.id === p.id)).toMatchObject({ uses: 1, givenCents: 1001 });
  });
  it("gives back what was paid for returned goods, not the full price", async () => {
    const so = await place(await shop(), [[cups, 2], [rice, 1]], { promoCode: (await promo({ percentBp: 1500 })).code });
    expect((await returnableOrderLines(db, so.id)).map((l) => l.unitPriceCents).sort((a, b) => a - b)).toEqual([1700, 4250]);
  });
  it("adds up in Xero and in product sales", async () => {
    const so = await place(await shop(), [[cups, 2], [rice, 3]], { promoCode: (await promo({ percentBp: 3333 })).code });
    const { ready, blocked } = await xeroWaiting(db, {}, TZ);
    expect(blocked.map((b) => b.id)).not.toContain(so.id);
    const x = ready.find((r) => r.id === so.id)!;
    expect(x.taxableCents + x.freeCents + x.gstCents).toBe(so.totalCents);
    const all = await db.select().from(salesOrders);
    const goods = all.filter((o) => o.status === "confirmed").reduce((t, o) => t + o.subtotalCents - o.discountCents, 0);
    const sold = (await productsSold(db, "2000-01-01", "2100-01-01", TZ)).reduce((t, r) => t + r.cents, 0);
    // To the cent, but for rounding on each line.
    expect(Math.abs(sold - goods)).toBeLessThan(all.length);
  });
});

describe("changing and deleting codes", () => {
  it("doesn't touch orders already placed, and keeps a code that has been used", async () => {
    const p = await promo();
    const so = await place(await shop(), [[cups, 1]], { promoCode: p.code });
    await updatePromo(db, p.id, { ...any, percentBp: 5000 });
    await edit(so, [{ productId: cups, qty: 2, unitPriceCents: 5000 }]);
    expect(await get(so.id)).toMatchObject({ discountCents: 1000 });
    await expect(deletePromo(db, p.id)).rejects.toThrow("can't be deleted");
    const unused = await promo();
    await deletePromo(db, unused.id);
    expect((await listPromos(db)).some((r) => r.promo.id === unused.id)).toBe(false);
  });
});

describe("in Chinese", () => {
  it("translates what customers are told", () => {
    expect(translate(zh, "This promo code needs an order of at least $100.00 before GST.")).toBe("使用这个优惠码，订单不含 GST 至少要 $100.00。");
    expect(translate(zh, "This promo code isn't valid.")).toBe("这个优惠码无效。");
    expect(translate(zh, "Promo code {code}", { code: "TEN" })).toBe("优惠码 TEN");
    expect(translate(zh, "Promo code TEN")).toBe("优惠码 TEN");
  });
});
