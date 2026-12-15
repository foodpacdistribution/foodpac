import { desc, eq, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customerNotices, users } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { NoticesClient } from "./notices-client";

export const metadata: Metadata = { title: "Customer Notices" };

export default async function NoticesPage() {
  await requireUser(STAFF);
  const db = await getDb();
  const s = await getSettings(db);
  const rows = await db
    .select({
      id: customerNotices.id,
      message: customerNotices.message,
      active: customerNotices.active,
      by: users.name,
      // The day it was sent, in the business's own timezone.
      sentOn: sql<string>`to_char(${customerNotices.createdAt} at time zone ${s.timezone}, 'YYYY-MM-DD')`,
    })
    .from(customerNotices)
    .leftJoin(users, eq(users.id, customerNotices.createdBy))
    .orderBy(desc(customerNotices.createdAt))
    .limit(50);
  return <NoticesClient notices={rows} />;
}
