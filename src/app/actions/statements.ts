"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { sendStatement } from "@/lib/statements";
import { todayIn } from "@/lib/time";

/** How many statements one call sends: the list sends a few at a time, so it can show progress. */
const PER_CALL = 5;

/** Emails these customers their statement of account, as of today. Says which didn't go and why. */
export async function emailStatements(ids: string[]) {
  return attempt<{ done: number; failed: { name: string; reason: string }[] }>(async () => {
    const me = await assertUser(STAFF);
    const db = await getDb();
    const today = todayIn((await getSettings(db)).timezone);
    const failed: { name: string; reason: string }[] = [];
    let done = 0;
    const wanted = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, PER_CALL);
    for (const [i, id] of wanted.entries()) {
      // Resend takes two emails a second.
      if (i > 0) await new Promise((r) => setTimeout(r, 600));
      const r = await sendStatement(db, id, today, me.id);
      if (r.sent) done++;
      else {
        const [c] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, id)).limit(1);
        failed.push({ name: c?.name ?? "—", reason: r.reason });
      }
    }
    revalidatePath("/admin/statements");
    return { data: { done, failed } };
  });
}
