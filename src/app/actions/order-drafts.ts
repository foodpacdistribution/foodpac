"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, PIPELINE } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { orderDrafts } from "@/lib/db/schema";
import { orderDraftSchema } from "@/lib/order-drafts";
import { UserError } from "@/lib/planning";
import { mayServeId } from "@/lib/rep-scope";

const UUID = /^[0-9a-f-]{36}$/i;

/** Saves (or replaces) the customer's draft order, to carry on with later. */
export async function saveOrderDraft(customerId: string, draft: unknown) {
  return attempt(async () => {
    const me = await assertUser(PIPELINE);
    if (!UUID.test(customerId)) throw new UserError("Choose a customer.");
    const db = await getDb();
    if (!(await mayServeId(db, me, customerId))) throw new UserError("This customer isn't yours.");
    const parsed = orderDraftSchema.safeParse(draft);
    if (!parsed.success) throw new UserError("The draft couldn't be read. Check the order and try again.");
    const data = parsed.data;
    await db
      .insert(orderDrafts)
      .values({ customerId, data, savedBy: me.id })
      .onConflictDoUpdate({ target: orderDrafts.customerId, set: { data, savedBy: me.id, updatedAt: sql`now()` } });
    revalidatePath("/admin/sales/drafts");
    return { message: "Draft saved" };
  });
}

/** Drops the customer's draft (thrown away, or the order was placed). */
export async function deleteOrderDraft(customerId: string) {
  return attempt(async () => {
    const me = await assertUser(PIPELINE);
    if (!UUID.test(customerId)) return;
    const db = await getDb();
    if (!(await mayServeId(db, me, customerId))) throw new UserError("This customer isn't yours.");
    await db.delete(orderDrafts).where(and(eq(orderDrafts.customerId, customerId)));
    revalidatePath("/admin/sales/drafts");
    revalidatePath("/admin/sales");
    return { message: "Draft deleted" };
  });
}
