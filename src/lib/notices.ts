import "server-only";
import { desc, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import type { DB } from "./db";
import { customerNotices } from "./db/schema";

// Notices from the office to every customer (back office: /admin/notices).

/** The cookie holding the notices this browser has closed, as a comma-separated list of ids. */
export const CLOSED_NOTICES_COOKIE = "fp_closed_notices";

/** Notices switched on, newest first, less the ones this browser has closed. */
export async function noticesToShow(db: DB) {
  const [rows, jar] = await Promise.all([
    db.select({ id: customerNotices.id, message: customerNotices.message }).from(customerNotices).where(eq(customerNotices.active, true)).orderBy(desc(customerNotices.createdAt)).limit(5),
    cookies(),
  ]);
  const closed = new Set((jar.get(CLOSED_NOTICES_COOKIE)?.value ?? "").split(","));
  return rows.filter((n) => !closed.has(n.id));
}
