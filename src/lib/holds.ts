import "server-only";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customerLogins, customers, orders, salesOrders } from "./db/schema";
import { UserError } from "./planning";
import { dueSql } from "./sale-payments";

// Locked accounts: the office locks a customer who owes too much (or for any other reason). While
// locked they can't place or change orders, staff can't place one for them, and their deliveries
// can't be put on a shipment or sent. What's already with a driver isn't pulled back.

type Held = { heldAt: Date | null };

export const isHeld = (c: Held) => c.heldAt !== null;

/** What the customer is told. Never the reason: that's the office's own note. */
export const HELD_MESSAGE = "Your account is on hold, so new orders can't be placed. Please contact us.";

/** Throws when a customer ordering for themselves is locked. */
export function assertCanOrder(c: Held) {
  if (isHeld(c)) throw new UserError(HELD_MESSAGE);
}

/** Throws when staff try to order for, or send goods to, a locked customer. */
export function assertNotHeld(c: Held & { name: string }) {
  if (isHeld(c)) throw new UserError(`${c.name}'s account is locked. Unlock it on their customer page first.`);
}

/** Of these deliveries, the ones for locked customers that aren't with a driver yet. */
export async function heldDeliveries(db: Pick<DB, "select">, orderIds: string[]) {
  if (!orderIds.length) return [];
  return db
    .select({ id: orders.id, number: orders.orderNumber, customer: customers.name })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(and(inArray(orders.id, orderIds), isNotNull(customers.heldAt), ne(orders.status, "dispatched")))
    .orderBy(orders.orderNumber);
}

/** Of these sales orders, the confirmed ones for locked customers that haven't shipped yet. */
export async function heldSales(db: DB, ids: string[]) {
  if (!ids.length) return [];
  return db
    .select({ id: salesOrders.id, number: salesOrders.number, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(inArray(salesOrders.id, ids), isNotNull(customers.heldAt), eq(salesOrders.status, "confirmed"), ne(salesOrders.fulfilment, "loaded")))
    .orderBy(salesOrders.number);
}

/** Throws when any of these deliveries is for a locked customer, naming them. */
export async function assertShippable(db: Pick<DB, "select">, orderIds: string[]) {
  const held = await heldDeliveries(db, orderIds);
  if (held.length) throw new UserError(`Account locked, can't ship: ${held.map((h) => `${h.number} (${h.customer})`).join(", ")}. Take it off, or unlock the customer first.`);
}

/** The same owner's other shops (any login that opens this one): locking one shop leaves these able to order. */
export async function ownersOtherShops(db: DB, customerId: string) {
  const logins = db.select({ userId: customerLogins.userId }).from(customerLogins).where(eq(customerLogins.customerId, customerId));
  const shops = db.select({ id: customerLogins.customerId }).from(customerLogins).where(inArray(customerLogins.userId, logins));
  return db
    .select({ id: customers.id, name: customers.name, code: customers.code, heldAt: customers.heldAt })
    .from(customers)
    .where(and(inArray(customers.id, shops), ne(customers.id, customerId)))
    .orderBy(asc(customers.name));
}

/** Locks an account, or changes the reason on one already locked. */
export async function holdCustomer(db: DB, id: string, reason: string | null, by: string) {
  const [c] = await db
    .update(customers)
    .set({ heldAt: sql`coalesce(${customers.heldAt}, now())`, heldReason: reason, heldBy: by })
    .where(eq(customers.id, id))
    .returning({ name: customers.name });
  if (!c) throw new UserError("Customer not found.");
  // Goods already with a driver aren't stopped by the lock: the office may want to call them.
  const [{ out }] = await db
    .select({ out: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.customerId, id), eq(orders.status, "dispatched")));
  return { name: c.name, out };
}

export async function releaseCustomer(db: DB, id: string) {
  const [c] = await db.update(customers).set({ heldAt: null, heldReason: null, heldBy: null }).where(eq(customers.id, id)).returning({ name: customers.name });
  if (!c) throw new UserError("Customer not found.");
  return c;
}

/** Locks a shop and the same owner's other shops. Ones locked already keep their own reason. */
export async function holdWithOtherShops(db: DB, id: string, reason: string | null, by: string) {
  const others = (await ownersOtherShops(db, id)).filter((s) => !isHeld(s));
  return db.transaction(async (tx) => {
    const first = await holdCustomer(tx as unknown as DB, id, reason, by);
    let out = first.out;
    for (const s of others) out += (await holdCustomer(tx as unknown as DB, s.id, reason, by)).out;
    return { name: first.name, out, others: others.length };
  });
}

/** Owes too much: more unpaid than their credit limit, or anything past its due date. */
export const owesTooMuch = (c: { creditLimitCents: number | null; unpaidCents: number; overdueCents: number }) =>
  c.overdueCents > 0 || (c.creditLimitCents !== null && c.unpaidCents > c.creditLimitCents);

/** How many customers owe too much and aren't locked yet, for the dashboard. Same rule as `owesTooMuch`. */
export async function owingCount(db: DB, today: string) {
  const owing = db
    .select({ id: salesOrders.customerId })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(ne(salesOrders.status, "cancelled"), eq(salesOrders.paymentStatus, "unpaid"), eq(customers.active, true), sql`${customers.heldAt} is null`))
    .groupBy(salesOrders.customerId, customers.creditLimitCents)
    .having(
      sql`coalesce(sum(${dueSql}) filter (where ${salesOrders.dueDate} < ${today}), 0) > 0 or (${customers.creditLimitCents} is not null and sum(${dueSql}) > ${customers.creditLimitCents})`,
    )
    .as("owing");
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(owing);
  return r.n;
}
