import "server-only";
import { and, count, desc, eq, isNull, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, promoCodes, salesOrders } from "./db/schema";
import { prettyDate } from "./dates";
import { aud } from "./money";
import { UserError } from "./planning";

// Promotion codes: an admin makes one (Promo Codes in the back office), gives it to customers, and
// they type it at checkout. Its discount comes off the goods before GST. A use is an order placed
// with it that wasn't cancelled, so cancelling an order gives the use back.

export type PromoCode = typeof promoCodes.$inferSelect;

/** "summer 10" and "SUMMER10" are the same code. */
export const cleanCode = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toUpperCase().slice(0, 40);

/** Orders that count as a use: not cancelled, and not the back order split off one (the same use). */
const used = () => and(ne(salesOrders.status, "cancelled"), isNull(salesOrders.backOrderOf));

/**
 * The code, if this customer can use it on goods that come to `subtotalCents` today; otherwise a
 * UserError saying why not. A code that's off, unknown or another customer's gets the same answer.
 * `lock` (inside the order's transaction): other orders using it wait until this one is placed.
 */
export async function checkPromo(db: DB, customer: { id: string }, code: string, subtotalCents: number, today: string, lock = false): Promise<PromoCode> {
  const q = db.select().from(promoCodes).where(eq(promoCodes.code, cleanCode(code))).limit(1);
  const [p] = await (lock ? q.for("update") : q);
  if (!p || !p.active || (p.customerId && p.customerId !== customer.id)) throw new UserError("This promo code isn't valid.");
  if (p.startsOn && today < p.startsOn) throw new UserError(`This promo code starts on ${prettyDate(p.startsOn, { day: "numeric", month: "short", year: "numeric" })}.`);
  if (p.endsOn && today > p.endsOn) throw new UserError("This promo code has ended.");
  if (p.maxUses !== null || p.oncePerCustomer) {
    const [n] = await db
      .select({ all: count(), mine: sql<number>`(count(*) filter (where ${salesOrders.customerId} = ${customer.id}))::int` })
      .from(salesOrders)
      .where(and(eq(salesOrders.promoCodeId, p.id), used()));
    if (p.oncePerCustomer && n.mine > 0) throw new UserError("You've already used this promo code.");
    if (p.maxUses !== null && n.all >= p.maxUses) throw new UserError("This promo code has been fully used.");
  }
  if (subtotalCents < p.minSubtotalCents) throw new UserError(`This promo code needs an order of at least ${aud(p.minSubtotalCents)} before GST.`);
  return p;
}

/** What an admin fills in for a code. Exactly one of `percentBp` and `amountCents`. */
export type PromoInput = Pick<PromoCode, "percentBp" | "amountCents" | "minSubtotalCents" | "startsOn" | "endsOn" | "maxUses" | "oncePerCustomer" | "customerId" | "note">;

const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

function checkInput(i: PromoInput) {
  if ((i.percentBp === null) === (i.amountCents === null)) throw new UserError("Enter a percentage or an amount to take off.");
  if (i.percentBp !== null && !(Number.isInteger(i.percentBp) && i.percentBp > 0 && i.percentBp <= 10_000)) throw new UserError("The percentage must be more than 0 and at most 100.");
  if (i.amountCents !== null && !(Number.isInteger(i.amountCents) && i.amountCents > 0 && i.amountCents <= 10_000_000)) throw new UserError("Enter how much to take off, e.g. 20.");
  if (!Number.isInteger(i.minSubtotalCents) || i.minSubtotalCents < 0 || i.minSubtotalCents > 100_000_000) throw new UserError("The minimum order must be an amount, e.g. 200.");
  if (i.maxUses !== null && !(Number.isInteger(i.maxUses) && i.maxUses > 0 && i.maxUses <= 1_000_000)) throw new UserError("The number of uses must be a whole number of 1 or more.");
  if ((i.startsOn && !isDay(i.startsOn)) || (i.endsOn && !isDay(i.endsOn))) throw new UserError("Choose a valid date.");
  if (i.startsOn && i.endsOn && i.endsOn < i.startsOn) throw new UserError("The last day must be on or after the first day.");
}

export async function createPromo(db: DB, by: string, code: string, input: PromoInput) {
  const clean = cleanCode(code);
  if (!/^[A-Z0-9_-]{3,30}$/.test(clean)) throw new UserError("A code is 3 to 30 letters and numbers, e.g. SUMMER10.");
  checkInput(input);
  const [row] = await db.insert(promoCodes).values({ ...input, code: clean, createdBy: by }).onConflictDoNothing({ target: promoCodes.code }).returning();
  if (!row) throw new UserError(`The code ${clean} already exists. Choose another.`);
  return row;
}

/** Changes a code from now on; orders already placed with it keep the discount they were given. */
export async function updatePromo(db: DB, id: string, input: PromoInput) {
  checkInput(input);
  const [row] = await db.update(promoCodes).set(input).where(eq(promoCodes.id, id)).returning();
  if (!row) throw new UserError("Promo code not found.");
  return row;
}

/** Deletes a code no order has used; one that has been used can only be switched off, so its record stays. */
export async function deletePromo(db: DB, id: string) {
  await db.transaction(async (t) => {
    // Locked, as an order being placed with it does: it can't be used between looking and deleting.
    const [p] = await t.select({ id: promoCodes.id }).from(promoCodes).where(eq(promoCodes.id, id)).for("update");
    if (!p) return;
    const [order] = await t.select({ id: salesOrders.id }).from(salesOrders).where(eq(salesOrders.promoCodeId, id)).limit(1);
    if (order) throw new UserError("Orders have used this code, so it can't be deleted. Turn it off instead.");
    await t.delete(promoCodes).where(eq(promoCodes.id, id));
  });
}

/** Every code, newest first, with how often it's been used and what it has given away. */
export async function listPromos(db: DB) {
  const uses = db
    .select({
      id: salesOrders.promoCodeId,
      n: sql<number>`(count(*) filter (where ${salesOrders.backOrderOf} is null))::int`.as("n"),
      off: sql<number>`sum(${salesOrders.discountCents})::float8`.as("off"),
    })
    .from(salesOrders)
    .where(and(ne(salesOrders.status, "cancelled"), sql`${salesOrders.promoCodeId} is not null`))
    .groupBy(salesOrders.promoCodeId)
    .as("uses");
  return db
    .select({ promo: promoCodes, customer: customers.name, uses: sql<number>`coalesce(${uses.n}, 0)::int`, givenCents: sql<number>`coalesce(${uses.off}, 0)::float8` })
    .from(promoCodes)
    .leftJoin(customers, eq(customers.id, promoCodes.customerId))
    .leftJoin(uses, eq(uses.id, promoCodes.id))
    .orderBy(desc(promoCodes.createdAt));
}
