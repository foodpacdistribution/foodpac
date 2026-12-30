import "server-only";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { DB } from "./db";
import { deliveryEvents, drivers, orderRefunds, salesOrderEvents, type SalesOrderEventKind, salesOrders, salesPayments, users } from "./db/schema";
import { invoiceNo } from "./doc-numbers";
import { paidOnline } from "./sale-payments";

/** One line of an order's history. `title` is English for the page to translate, with `vars` filled in. */
export type HistoryEntry = {
  at: Date;
  kind: "placed" | "invoice" | "email" | "money" | "refund" | "delivery" | "failed" | "change" | "cancelled" | "back_order";
  title: string;
  vars?: Record<string, string>;
  detail?: string | null;
  /** Who did it: staff, the customer, or the driver. */
  by?: string | null;
  href?: string;
};

const LOGGED: Record<SalesOrderEventKind, { kind: HistoryEntry["kind"]; title: string }> = {
  confirmed: { kind: "change", title: "Confirmed" },
  edited: { kind: "change", title: "Order changed" },
  customer_edited: { kind: "change", title: "Changed by the customer" },
  day_moved: { kind: "delivery", title: "Delivery day moved" },
  invoice_date: { kind: "invoice", title: "Invoice date set" },
  invoice_emailed: { kind: "email", title: "Invoice emailed" },
  marked_paid: { kind: "money", title: "Marked as paid" },
  marked_unpaid: { kind: "money", title: "Marked as unpaid" },
  credit_applied: { kind: "money", title: "Store credit used" },
  shipped: { kind: "delivery", title: "Marked shipped" },
  unshipped: { kind: "delivery", title: "Marked not shipped" },
  split: { kind: "back_order", title: "Goods moved to a back order" },
  back_order_sent: { kind: "back_order", title: "Back order sent" },
  back_order_cancelled: { kind: "cancelled", title: "Back order cancelled" },
  cancelled: { kind: "cancelled", title: "Cancelled" },
};

const METHOD: Record<string, string> = { bank_transfer: "bank transfer", cash: "cash", cheque: "cheque", card: "card", other: "other" };
const money = (c: number) => `$${(c / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Everything that happened to an order, oldest first: what staff did (noted as they do it, see
 * order-log), and what its own records show (placed, invoiced, payments, refunds, the delivery),
 * so orders from before the notes began have a history too.
 */
export async function orderHistory(db: DB, so: typeof salesOrders.$inferSelect): Promise<HistoryEntry[]> {
  const [logged, payments, refunds, delivery, children, parent] = await Promise.all([
    db.select().from(salesOrderEvents).where(eq(salesOrderEvents.salesOrderId, so.id)).orderBy(asc(salesOrderEvents.createdAt)),
    db.select().from(salesPayments).where(eq(salesPayments.salesOrderId, so.id)),
    db.select().from(orderRefunds).where(eq(orderRefunds.salesOrderId, so.id)),
    so.deliveryOrderId
      ? db
          .select({ e: deliveryEvents, driver: drivers.name })
          .from(deliveryEvents)
          .leftJoin(drivers, eq(drivers.id, deliveryEvents.driverId))
          .where(and(eq(deliveryEvents.orderId, so.deliveryOrderId), ne(deliveryEvents.type, "route_started")))
      : Promise.resolve([]),
    db.select({ id: salesOrders.id, number: salesOrders.number, createdAt: salesOrders.createdAt }).from(salesOrders).where(eq(salesOrders.backOrderOf, so.id)),
    so.backOrderOf ? db.select({ id: salesOrders.id, number: salesOrders.number }).from(salesOrders).where(eq(salesOrders.id, so.backOrderOf)).limit(1) : Promise.resolve([]),
  ]);

  // Everyone named in it, in one lookup.
  const ids = new Set<string>();
  const add = (id: string | null | undefined) => id && ids.add(id);
  add(so.userId);
  logged.forEach((e) => add(e.userId));
  payments.forEach((p) => (add(p.createdBy), add(p.voidedBy)));
  refunds.forEach((r) => add(r.createdBy));
  delivery.forEach((d) => add(d.e.userId));
  const people = ids.size ? await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(inArray(users.id, [...ids])) : [];
  const who = new Map(people.map((u) => [u.id, u]));
  const name = (id: string | null | undefined) => (id ? (who.get(id)?.name ?? null) : null);

  const out: HistoryEntry[] = [];
  const placer = so.userId ? who.get(so.userId) : undefined;
  out.push(
    parent[0]
      ? { at: so.createdAt, kind: "back_order", title: "Back order split off {number}", vars: { number: parent[0].number }, by: placer?.name, href: `/admin/sales/${parent[0].id}` }
      : { at: so.createdAt, kind: "placed", title: placer?.role === "customer" ? "Ordered online" : "Order entered", by: placer?.name },
  );
  if (so.invoicedAt) out.push({ at: so.invoicedAt, kind: "invoice", title: "Tax invoice {number} issued", vars: { number: invoiceNo(so.number) } });

  for (const e of logged) out.push({ at: e.createdAt, ...LOGGED[e.kind], detail: e.detail, by: name(e.userId) });
  const has = (k: SalesOrderEventKind) => logged.some((e) => e.kind === k);
  // From before the notes began: only the last time is known.
  if (so.invoiceSentAt && !has("invoice_emailed")) out.push({ at: so.invoiceSentAt, kind: "email", title: "Invoice emailed", detail: so.invoiceSentTo });
  if (so.cancelledAt && !has("cancelled") && !has("back_order_cancelled")) out.push({ at: so.cancelledAt, kind: "cancelled", title: "Cancelled" });
  // Once the order has been changed, what was paid online is among its payments.
  if (so.paymentMethod === "card" && so.paidAt && !payments.some((p) => paidOnline(so, p))) out.push({ at: so.paidAt, kind: "money", title: "Paid by card", detail: money(so.totalCents - so.creditAppliedCents) });
  if (so.xeroExportedAt) out.push({ at: so.xeroExportedAt, kind: "invoice", title: "Exported to Xero" });

  for (const p of payments) {
    const ref = [p.reference, p.notes].filter(Boolean).join(" · ");
    out.push({ at: p.createdAt, kind: "money", title: "Payment received {amount}", vars: { amount: money(p.amountCents) }, detail: [METHOD[p.method] ?? p.method, `paid ${p.paidOn}`, ref].filter(Boolean).join(" · "), by: name(p.createdBy) });
    if (p.voidedAt) out.push({ at: p.voidedAt, kind: "cancelled", title: "Payment removed {amount}", vars: { amount: money(p.amountCents) }, by: name(p.voidedBy) });
  }
  for (const r of refunds) {
    out.push({ at: r.createdAt, kind: "refund", title: "Refund {amount} started", vars: { amount: money(r.amountCents) }, detail: r.status === "failed" ? r.error : null, by: name(r.createdBy) });
    if (r.sentAt) out.push({ at: r.sentAt, kind: "refund", title: "Refund {amount} sent", vars: { amount: money(r.amountCents) } });
  }
  for (const { e, driver } of delivery) {
    const by = driver ?? name(e.userId);
    if (e.type === "delivered") out.push({ at: e.createdAt, kind: "delivery", title: "Delivered", detail: [e.recipient && `signed by ${e.recipient}`, e.note].filter(Boolean).join(" · ") || null, by });
    else out.push({ at: e.createdAt, kind: "failed", title: "Delivery failed", detail: [e.reason, e.note].filter(Boolean).join(" · ") || null, by });
  }
  // Split off before the notes began (or by delivery / shipping, which split on their own).
  for (const c of children.filter((c) => !logged.some((e) => e.kind === "split" && e.detail === c.number))) out.push({ at: c.createdAt, kind: "back_order", title: "Back order {number}", vars: { number: c.number }, href: `/admin/sales/${c.id}` });

  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}
