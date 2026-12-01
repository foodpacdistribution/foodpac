import "server-only";
import { and, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers } from "./db/schema";
import { FieldError, UserError } from "./planning";

/** The customer who already has this code (whatever its case), other than `exceptId`; null when it's free. */
export async function codeOwner(db: DB, code: string, exceptId?: string | null) {
  const [c] = await db
    .select({ id: customers.id, code: customers.code, name: customers.name })
    .from(customers)
    .where(and(sql`lower(${customers.code}) = lower(${code})`, ...(exceptId ? [ne(customers.id, exceptId)] : [])))
    .limit(1);
  return c ?? null;
}

/** Refuses a code another customer has, saying whose it is. The database refuses it too (customers_code_key), so two people saving at once can't both have it. */
export async function assertCodeFree(db: DB, code: string, exceptId?: string | null) {
  const owner = await codeOwner(db, code, exceptId);
  if (owner) throw new FieldError(`Customer code ${owner.code} is already used by ${owner.name}. Enter a different one.`, "code");
}

/** Turns the database's "code already used" refusal into words for the form; anything else is rethrown. */
export function codeTaken(err: unknown, code?: string): never {
  const e = err as { code?: string; cause?: { code?: string; constraint_name?: string; constraint?: string; message?: string }; message?: string };
  const pgCode = e.cause?.code ?? e.code;
  const where = e.cause?.constraint_name ?? e.cause?.constraint ?? e.cause?.message ?? e.message ?? "";
  if (pgCode === "23505" && /customers_code_key/.test(where)) throw code ? new FieldError(`Customer code ${code} is already used by another customer.`, "code") : new UserError("That customer code is already used by another customer.");
  throw err;
}
