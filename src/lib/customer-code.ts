import "server-only";
import { UserError } from "./planning";

/** Turns the database's "code already used" refusal into words for the form; anything else is rethrown. */
export function codeTaken(err: unknown, code?: string): never {
  const e = err as { code?: string; cause?: { code?: string; constraint_name?: string; constraint?: string; message?: string }; message?: string };
  const pgCode = e.cause?.code ?? e.code;
  const where = e.cause?.constraint_name ?? e.cause?.constraint ?? e.cause?.message ?? e.message ?? "";
  if (pgCode === "23505" && /customers_code_key/.test(where)) throw new UserError(code ? `Customer code ${code} is already used by another customer.` : "That customer code is already used by another customer.");
  throw err;
}
