import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { listDrafts } from "@/lib/order-drafts";
import { getSettings } from "@/lib/planning";
import { DraftsClient } from "./drafts-client";

export const metadata: Metadata = { title: "Draft orders" };

export default async function DraftsPage() {
  await requireUser(STAFF);
  const db = await getDb();
  const [rows, s] = await Promise.all([listDrafts(db), getSettings(db)]);
  return (
    <DraftsClient
      drafts={rows.map((d) => {
        const at = new Date(d.updatedAt);
        return {
          customerId: d.customerId,
          customer: d.customer,
          code: d.code,
          products: d.data.lines.length,
          // Goods only, before GST and delivery: what the typed lines come to.
          goodsCents: d.data.lines.reduce((t, l) => t + Math.max(0, Math.round(Number(l.qty) || 0)) * Math.round((Number(l.price.replace(/[$,\s]/g, "")) || 0) * 100), 0),
          deliveryDate: d.data.delivery.deliveryDate,
          savedBy: d.savedBy,
          savedOn: at.toLocaleDateString("en-CA", { timeZone: s.timezone }),
          savedAt: at.toLocaleTimeString("en-AU", { timeZone: s.timezone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, ""),
        };
      })}
    />
  );
}
