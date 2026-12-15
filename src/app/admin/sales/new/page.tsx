import type { Metadata } from "next";
import { PIPELINE, requireUser } from "@/lib/auth/dal";
import { mayServeId } from "@/lib/rep-scope";
import { getDb } from "@/lib/db";
import { quoteWithItems } from "@/lib/quotes";
import { orderFormData } from "../form-data";
import { OrderForm } from "../order-form";
import { asEntered } from "@/lib/stock-units";
import { listDrafts } from "@/lib/order-drafts";
import { getSettings } from "@/lib/planning";
import type { FormDraft } from "../order-form";

export const metadata: Metadata = { title: "New Order" };

/**
 * ?customer= preselects who it's for; ?exchange= is a customer return whose credit pays for
 * replacement goods; ?quote= is an accepted quote whose lines and prices become the order; ?add=
 * lists products (comma-separated ids) to start with.
 */
export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ customer?: string; exchange?: string; quote?: string; add?: string }> }) {
  const me = await requireUser(PIPELINE);
  const sp = await searchParams;
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
  const db = await getDb();
  const quoteId = uuid(sp.quote);
  const found0 = quoteId ? await quoteWithItems(db, quoteId) : null;
  // Sales staff: only their own customers' quotes, and no exchanges (those are the office's).
  const found = found0 && (await mayServeId(db, me, found0.quote.customerId)) ? found0 : null;
  const sales = me.role === "sales";
  // The quote's customer is offered even if they've since been made inactive.
  const data = await orderFormData(db, { ...(found ? { customerId: found.quote.customerId } : {}), user: me });
  // Drafts saved for the customers this person may order for, with when they were saved (business time).
  const [drafts0, s] = await Promise.all([listDrafts(db), getSettings(db)]);
  const mine = new Set(data.customers.map((c) => c.id));
  const drafts: Record<string, FormDraft> = {};
  for (const d of drafts0) {
    if (!mine.has(d.customerId)) continue;
    const at = new Date(d.updatedAt);
    drafts[d.customerId] = {
      data: d.data,
      savedBy: d.savedBy,
      savedOn: at.toLocaleDateString("en-CA", { timeZone: s.timezone }),
      savedAt: at.toLocaleTimeString("en-AU", { timeZone: s.timezone, hour: "numeric", minute: "2-digit" }).replace(/\s/g, ""),
    };
  }
  // A quote that already became an order isn't offered again (the server refuses it too).
  const quote =
    found && !found.quote.salesOrderId
      ? {
          id: found.quote.id,
          number: found.quote.number,
          customerId: found.quote.customerId,
          deliveryFeeCents: found.quote.deliveryFeeCents,
          lines: found.items.filter((it) => it.productId).map((it) => ({ productId: it.productId!, ...asEntered(it) })),
        }
      : undefined;
  // A fresh key per form, so a double-click or a retry can't place the order twice.
  return <OrderForm mode="new" {...data} idempotencyKey={crypto.randomUUID()}
      backHref={sales ? (uuid(sp.customer) ? `/admin/customers/${uuid(sp.customer)}` : "/admin/customers") : undefined} initialCustomerId={uuid(sp.customer)} startProducts={(sp.add ?? "").split(",").filter((id) => uuid(id)).slice(0, 50)} exchangeReturnId={sales ? undefined : uuid(sp.exchange)} quote={quote} drafts={drafts} />;
}
