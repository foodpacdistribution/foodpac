"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customerNotices } from "@/lib/db/schema";
import { UserError } from "@/lib/planning";

/** The longest notice: a few sentences, not a letter. */
const MAX = 500;

function revalidate() {
  revalidatePath("/admin/notices");
  // Every customer page shows the notices (the shop's layout and the account's).
  revalidatePath("/", "layout");
}

/** Puts a new notice in front of every customer. */
export async function publishNotice(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await assertUser(STAFF);
    const message = String(form.get("message") ?? "").trim();
    if (!message) throw new UserError("Write the notice first.");
    if (message.length > MAX) throw new UserError(`Keep the notice under ${MAX} characters.`);
    const db = await getDb();
    await db.insert(customerNotices).values({ message, createdBy: me.id });
    revalidate();
    return { message: "Notice sent to every customer" };
  });
}

/** Switches a notice on (customers see it again) or off (gone for everyone). */
export async function setNoticeActive(id: string, active: boolean) {
  return attempt(async () => {
    await assertUser(STAFF);
    const db = await getDb();
    await db.update(customerNotices).set({ active }).where(eq(customerNotices.id, id));
    revalidate();
    return { message: active ? "Notice switched on" : "Notice switched off" };
  });
}

export async function deleteNotice(id: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const db = await getDb();
    await db.delete(customerNotices).where(eq(customerNotices.id, id));
    revalidate();
    return { message: "Notice deleted" };
  });
}
