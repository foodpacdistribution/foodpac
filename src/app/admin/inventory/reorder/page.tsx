import { asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { suppliers } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { reorderSuggestions } from "@/lib/purchasing/reorder";
import { todayIn } from "@/lib/time";
import { ReorderClient } from "./reorder-client";

export const metadata: Metadata = { title: "Reorder suggestions" };

const pick = (v: string | undefined, allowed: number[], fallback: number) => (allowed.includes(Number(v)) ? Number(v) : fallback);

export default async function ReorderPage({ searchParams }: { searchParams: Promise<{ weeks?: string; cover?: string }> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const lookbackWeeks = pick(sp.weeks, [4, 8, 12], 8);
  const coverWeeks = pick(sp.cover, [2, 4, 6, 8], 4);
  const db = await getDb();
  const today = todayIn((await getSettings(db)).timezone);
  const [lines, supplierRows] = await Promise.all([
    reorderSuggestions(db, { today, lookbackWeeks, coverWeeks }),
    db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.active, true)).orderBy(asc(suppliers.name)),
  ]);
  return <ReorderClient lines={lines} suppliers={supplierRows} today={today} lookbackWeeks={lookbackWeeks} coverWeeks={coverWeeks} />;
}
