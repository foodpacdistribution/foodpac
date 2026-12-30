import "server-only";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, deliveryEvents, deliveryProofs, products, salesOrderItems, salesOrders } from "./db/schema";
import { productImageUrl } from "./product-image";
import { dueSql, notAwaitingCard } from "./sale-payments";
import { invoiceNo } from "./doc-numbers";
import { shippingFor } from "./delivery-state";
import { todayIn } from "./time";

// A confirmed order's invoice is the tax invoice, issued the day it was confirmed. Staff can still
// change the order afterwards (stock follows); nothing goes to the customer until staff email it.

type SO = typeof salesOrders.$inferSelect;

/** What a newly confirmed order sets: its tax invoice is issued now (dated `invoiceDate` if given, else the order day). */
export const issueInvoice = (now = new Date(), invoiceDate?: string) => ({ invoiceStatus: "final" as const, invoicedAt: now, ...(invoiceDate ? { invoiceDate } : {}) });

/** The date on an order's tax invoice: the one staff set, else the day the order was placed. */
export const invoiceDay = (so: Pick<SO, "invoiceDate" | "createdAt">, timeZone: string) => so.invoiceDate ?? todayIn(timeZone, so.createdAt);

/** invoiceDay in SQL, as 'YYYY-MM-DD' text (compares and sorts like the date). */
export const invoiceDaySql = (timeZone: string) => sql<string>`coalesce(${salesOrders.invoiceDate}, (${salesOrders.createdAt} at time zone ${timeZone})::date)::text`;

/** What a line really brought in, ex GST: its share of the order's promotion code taken off. For queries that join its order. */
export const netLineCents = sql<number>`(case when ${salesOrders.discountCents} > 0 and ${salesOrders.subtotalCents} > 0 then round(${salesOrderItems.lineCents} * (${salesOrders.subtotalCents} - ${salesOrders.discountCents})::numeric / ${salesOrders.subtotalCents})::int else ${salesOrderItems.lineCents} end)`;

/** The date printed on the invoice: its invoice date, or for an order not confirmed yet, today. */
export const issuedText = (so: Pick<SO, "invoiceStatus" | "invoiceDate" | "createdAt">, timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat("en-AU", { timeZone, dateStyle: "long" }).format(so.invoiceStatus === "final" ? dayAt(invoiceDay(so, timeZone)) : now);

/** A 'YYYY-MM-DD' day as an instant that falls on that day in Australian timezones, for formatting. */
export const dayAt = (day: string) => new Date(`${day}T12:00:00Z`);

/** An invoice the customer still has to pay: final, unpaid, not cancelled (a card order not paid yet is Stripe's). */
export const openInvoice = () =>
  and(eq(salesOrders.invoiceStatus, "final"), eq(salesOrders.paymentStatus, "unpaid"), ne(salesOrders.status, "cancelled"), notAwaitingCard());

/**
 * A customer's open (final, unpaid) invoices, oldest first, with what's owing and overdue.
 * `totalCents` is what's left to pay on each; `billedCents` what it was for.
 */
export async function accountStatement(db: DB, customerId: string, today: string, timeZone: string) {
  const issued = invoiceDaySql(timeZone);
  const open = await db
    .select({ id: salesOrders.id, number: salesOrders.number, issued, dueDate: salesOrders.dueDate, totalCents: sql<number>`(${dueSql})::int`, billedCents: salesOrders.totalCents })
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, customerId), openInvoice()))
    .orderBy(asc(issued), asc(salesOrders.number));
  const invoices = open.map((r) => ({ ...r, number: invoiceNo(r.number), overdue: !!r.dueDate && r.dueDate < today }));
  return {
    invoices,
    owingCents: invoices.reduce((t, r) => t + r.totalCents, 0),
    overdueCents: invoices.filter((r) => r.overdue).reduce((t, r) => t + r.totalCents, 0),
  };
}

/** Photo URLs for the lines (quotes, pick lists…) whose product has a photo (productId → URL). */
export async function invoiceImages(db: DB, items: { productId: string | null }[]) {
  const ids = [...new Set(items.map((i) => i.productId).filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const rows = await db
    .select({ id: products.id, imageAt: products.imageAt, hasImage: sql<boolean>`${products.image} is not null` })
    .from(products)
    .where(inArray(products.id, ids));
  return Object.fromEntries(rows.filter((r) => r.hasImage).map((r) => [r.id, productImageUrl(r)])) as Record<string, string>;
}

export type DeliveryProof = { at: Date; recipient: string | null; signatureId: string | null };

/**
 * The signed delivery for an order's invoice: when it was delivered, who took it and the id of
 * their signature (served by /api/proofs/[id]). Null until the order has been delivered.
 */
export async function deliveryProof(db: DB, so: Pick<SO, "deliveryOrderId">): Promise<DeliveryProof | null> {
  if (!so.deliveryOrderId) return null;
  return (await proofsByDelivery(db, [so.deliveryOrderId])).get(so.deliveryOrderId) ?? null;
}

/** deliveryProof for many at once: delivery order id → its latest delivery (undelivered ones are left out). */
async function proofsByDelivery(db: DB, deliveryOrderIds: string[]) {
  const proofs = new Map<string, DeliveryProof>();
  if (!deliveryOrderIds.length) return proofs;
  const events = await db
    .select({ id: deliveryEvents.id, orderId: deliveryEvents.orderId, at: deliveryEvents.createdAt, recipient: deliveryEvents.recipient })
    .from(deliveryEvents)
    .where(and(inArray(deliveryEvents.orderId, deliveryOrderIds), eq(deliveryEvents.type, "delivered")))
    .orderBy(asc(deliveryEvents.createdAt));
  const latest = new Map(events.map((e) => [e.orderId, e]));
  if (!latest.size) return proofs;
  const signatures = await db
    .select({ id: deliveryProofs.id, eventId: deliveryProofs.eventId })
    .from(deliveryProofs)
    .where(and(inArray(deliveryProofs.eventId, [...latest.values()].map((e) => e.id)), eq(deliveryProofs.kind, "signature")));
  const signatureOf = new Map(signatures.map((x) => [x.eventId, x.id]));
  for (const [orderId, e] of latest) proofs.set(orderId, { at: e.at, recipient: e.recipient, signatureId: signatureOf.get(e.id) ?? null });
  return proofs;
}

/** The proof of delivery as the invoice shows it: time in the business's timezone, signature URL. */
export async function invoiceDelivery(db: DB, so: Pick<SO, "deliveryOrderId">, timeZone: string) {
  const proof = await deliveryProof(db, so);
  return proof && shownDelivery(proof, timeZone);
}

function shownDelivery(proof: DeliveryProof, timeZone: string) {
  return {
    at: new Intl.DateTimeFormat("en-AU", { timeZone, dateStyle: "long", timeStyle: "short" }).format(proof.at),
    recipient: proof.recipient,
    signatureUrl: proof.signatureId ? `/api/proofs/${proof.signatureId}` : null,
  };
}

/**
 * Everything the chosen orders' invoices show, in the order asked for, in a handful of queries
 * however many there are. Chosen by sales order (`ids`) or by the delivery order made from them
 * (`deliveries`); ones that don't exist, or deliveries with no sales order, are left out.
 */
export async function invoicesToPrint(db: DB, pick: { ids: string[] } | { deliveries: string[] }, timeZone: string, now = new Date()) {
  const wanted = "ids" in pick ? pick.ids : pick.deliveries;
  if (!wanted.length) return [];
  const column = "ids" in pick ? salesOrders.id : salesOrders.deliveryOrderId;
  const found = await db.select({ so: salesOrders, customer: customers }).from(salesOrders).innerJoin(customers, eq(customers.id, salesOrders.customerId)).where(inArray(column, wanted));
  if (!found.length) return [];
  const [items, proofs, shipping] = await Promise.all([
    db.select().from(salesOrderItems).where(inArray(salesOrderItems.salesOrderId, found.map((r) => r.so.id))),
    proofsByDelivery(db, found.map((r) => r.so.deliveryOrderId).filter((x): x is string => !!x)),
    shippingFor(db, found.filter((r) => r.so.invoiceStatus === "final").map((r) => r.so)),
  ]);
  const place = new Map(wanted.map((id, i) => [id, i]));
  const rank = (so: SO) => place.get(("ids" in pick ? so.id : so.deliveryOrderId) ?? "") ?? 0;
  return found
    .sort((a, b) => rank(a.so) - rank(b.so))
    .map(({ so, customer }) => {
      const proof = so.deliveryOrderId ? proofs.get(so.deliveryOrderId) : undefined;
      return {
        so,
        customer,
        items: items.filter((it) => it.salesOrderId === so.id),
        // A tax invoice shows its invoice date; an order not confirmed yet is dated the day it's printed.
        issued: issuedText(so, timeZone, now),
        delivery: proof ? shownDelivery(proof, timeZone) : null,
        shipping: shipping.get(so.id) ?? null,
      };
    });
}
