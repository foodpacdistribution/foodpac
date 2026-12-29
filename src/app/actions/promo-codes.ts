"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { promoCodes } from "@/lib/db/schema";
import { parseDollars } from "@/lib/money";
import { UserError } from "@/lib/planning";
import { createPromo, deletePromo, type PromoInput, updatePromo } from "@/lib/promo-codes";

// Codes give money away, so only admins make or change them.

const UUID = /^[0-9a-f-]{36}$/i;
const text = (f: FormData, k: string, max: number) => String(f.get(k) ?? "").trim().slice(0, max) || null;

function read(form: FormData): PromoInput {
  const percent = form.get("kind") !== "amount";
  const value = text(form, "value", 20);
  const min = text(form, "min", 20);
  const minCents = min === null ? 0 : parseDollars(min);
  if (minCents === null) throw new UserError("The minimum order must be an amount, e.g. 200.");
  const uses = text(form, "maxUses", 10);
  const customerId = text(form, "customerId", 40);
  if (customerId && !UUID.test(customerId)) throw new UserError("Choose a customer.");
  return {
    // "12.5" → 1250 hundredths of a percent; anything unreadable is refused by the checks that follow.
    percentBp: percent ? Math.round(Number(value?.replace(/[%\s]/g, "") || NaN) * 100) : null,
    amountCents: percent ? null : (parseDollars(value) ?? 0),
    minSubtotalCents: minCents,
    startsOn: text(form, "startsOn", 10),
    endsOn: text(form, "endsOn", 10),
    maxUses: uses === null ? null : Number(uses),
    oncePerCustomer: form.get("oncePerCustomer") === "on",
    customerId,
    note: text(form, "note", 200),
  };
}

/** Makes a code, or with an `id` changes one (its name stays: customers may have it already). */
export async function savePromoCode(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await assertUser(["admin"]);
    const db = await getDb();
    const id = text(form, "id", 40);
    if (id && !UUID.test(id)) throw new UserError("Promo code not found.");
    const saved = id ? await updatePromo(db, id, read(form)) : await createPromo(db, me.id, String(form.get("code") ?? ""), read(form));
    revalidatePath("/admin/promo-codes");
    return { message: id ? `${saved.code} saved` : `${saved.code} is ready to use` };
  });
}

export async function setPromoActive(id: string, active: boolean) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    await db.update(promoCodes).set({ active: active === true }).where(eq(promoCodes.id, String(id)));
    revalidatePath("/admin/promo-codes");
    return { message: active ? "Promo code switched on" : "Promo code switched off" };
  });
}

export async function removePromoCode(id: string) {
  return attempt(async () => {
    await assertUser(["admin"]);
    await deletePromo(await getDb(), String(id));
    revalidatePath("/admin/promo-codes");
    return { message: "Promo code deleted" };
  });
}
