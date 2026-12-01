import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { customerLogins, customers, users } from "../db/schema";
import { verifyPassword } from "./password";

// People sign in with their email; customers can also use their customer code (C1001), which stays
// with the shop when it changes hands.

type User = typeof users.$inferSelect;

/** What was typed in the sign-in box, the same however it's written: "c1001 " is C1001. */
export const loginId = (raw: unknown) => String(raw ?? "").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 200);

/** The portal logins of the customer with this code, oldest first. */
export async function loginsByCode(db: DB, id: string): Promise<{ user: User; code: string; customerId: string }[]> {
  if (!id) return [];
  return db
    .select({ user: users, code: customers.code, customerId: customers.id })
    .from(customers)
    .innerJoin(customerLogins, eq(customerLogins.customerId, customers.id))
    .innerJoin(users, eq(users.id, customerLogins.userId))
    .where(and(sql`lower(${customers.code}) = ${id}`, eq(users.role, "customer")))
    .orderBy(asc(users.createdAt))
    .limit(10);
}

/**
 * Whose login this is (and the shop, when a code said which), or null. A code only works once the customer has chosen their own password:
 * codes run in order and are easy to guess, and the starting password the office gives out is the
 * same for many customers, so code + starting password would let anyone in. The first sign-in is
 * with the email.
 */
export async function findLogin(db: DB, id: string, password: string): Promise<{ user: User; customerId: string | null } | null> {
  const [byEmail] = await db.select().from(users).where(eq(users.email, id)).limit(1);
  if (byEmail) return (await verifyPassword(password, byEmail.passwordHash)) ? { user: byEmail, customerId: null } : null;
  for (const { user, customerId } of await loginsByCode(db, id)) {
    if (!user.mustChangePassword && (await verifyPassword(password, user.passwordHash))) return { user, customerId };
  }
  return null;
}
