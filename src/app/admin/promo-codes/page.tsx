import { asc } from "drizzle-orm";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { listPromos } from "@/lib/promo-codes";
import { todayIn } from "@/lib/time";
import { PromoCodesClient } from "./promo-codes-client";

export const metadata: Metadata = { title: "Promo Codes" };

export default async function PromoCodesPage() {
  await requireUser(["admin"]);
  const db = await getDb();
  const [rows, who, s] = await Promise.all([listPromos(db), db.select({ id: customers.id, name: customers.name, code: customers.code }).from(customers).orderBy(asc(customers.name)), getSettings(db)]);
  return (
    <PromoCodesClient
      today={todayIn(s.timezone)}
      customers={who}
      codes={rows.map(({ promo: p, customer, uses, givenCents }) => ({
        id: p.id,
        code: p.code,
        percentBp: p.percentBp,
        amountCents: p.amountCents,
        minSubtotalCents: p.minSubtotalCents,
        startsOn: p.startsOn,
        endsOn: p.endsOn,
        maxUses: p.maxUses,
        oncePerCustomer: p.oncePerCustomer,
        customerId: p.customerId,
        customer,
        note: p.note,
        active: p.active,
        uses,
        givenCents,
      }))}
    />
  );
}
