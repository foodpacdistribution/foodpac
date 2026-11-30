import "server-only";
import { and, desc, eq, gte, ilike, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { shiftDate } from "./dates";
import type { DB } from "./db";
import { customers, orders, salesOrders } from "./db/schema";
import { missedDelivery } from "./staff-orders";

// The Sales Orders list: its views and search, shared by the page and its spreadsheet export.

export const SALES_VIEWS = ["open", "missed", "invoice", "delivered", "email", "unpaid", "overdue", "all", "cancelled"] as const;
/** Orders on one page of the list: as many as can be printed in one go. */
export const SALES_PAGE = 200;

export type SalesFilters = { view: (typeof SALES_VIEWS)[number]; q: string; from?: string; to?: string };

/** The list's view and search from the page address; anything unexpected is left out. */
export function salesFilters(sp: Record<string, string | string[] | undefined>): SalesFilters {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(one(k)) ? one(k) : undefined);
  return { view: SALES_VIEWS.find((v) => v === one("view")) ?? "open", q: one("q").trim().slice(0, 100), from: date("from"), to: date("to") };
}

/** Still owing past their due date. */
export const overdueOrders = (today: string) => and(ne(salesOrders.status, "cancelled"), eq(salesOrders.paymentStatus, "unpaid"), lt(salesOrders.dueDate, today));

/** Delivered, but the invoice is still a proforma. */
export const deliveredToInvoice = () =>
  and(
    eq(salesOrders.status, "confirmed"),
    eq(salesOrders.invoiceStatus, "proforma"),
    sql`exists (select 1 from ${orders} d where d.id = ${salesOrders.deliveryOrderId} and d.status = 'delivered')`,
  );

/** Final, still owing, and not emailed to the customer yet. */
export const finalToEmail = () =>
  and(ne(salesOrders.status, "cancelled"), eq(salesOrders.invoiceStatus, "final"), ne(salesOrders.paymentMethod, "card"), eq(salesOrders.paymentStatus, "unpaid"), isNull(salesOrders.invoiceSentAt));

/** Needs `customers` joined: the search covers the customer's name. */
export function salesWhere({ view, q, from, to }: SalesFilters, today: string) {
  return and(
    view === "open"
      ? and(ne(salesOrders.status, "cancelled"), from ? undefined : or(gte(salesOrders.deliveryDate, shiftDate(today, -1)), missedDelivery(today)))
      : view === "missed"
        ? missedDelivery(today)
        : view === "invoice"
          ? // Confirmed orders whose invoice is still a proforma, waiting to be finalised.
            and(eq(salesOrders.status, "confirmed"), eq(salesOrders.invoiceStatus, "proforma"))
          : view === "unpaid"
            ? and(ne(salesOrders.status, "cancelled"), eq(salesOrders.paymentStatus, "unpaid"))
            : view === "delivered"
              ? deliveredToInvoice()
              : view === "email"
                ? finalToEmail()
            : view === "overdue"
              ? overdueOrders(today)
              : view === "cancelled"
                ? eq(salesOrders.status, "cancelled")
                : undefined,
    q ? or(ilike(salesOrders.number, `%${q}%`), ilike(customers.name, `%${q}%`)) : undefined,
    from ? gte(salesOrders.deliveryDate, from) : undefined,
    to ? lte(salesOrders.deliveryDate, to) : undefined,
  );
}

/** By delivery day for work still to do, newest first otherwise. The number settles ties, so pages don't overlap. */
export function salesOrder(view: SalesFilters["view"]) {
  return view === "open" || view === "missed" || view === "invoice" || view === "delivered" || view === "email" || view === "overdue"
    ? [sql`${salesOrders.deliveryDate} asc`, sql`${salesOrders.createdAt} asc`, sql`${salesOrders.number} asc`]
    : [desc(salesOrders.createdAt), desc(salesOrders.number)];
}

/** Totals over everything the list matches, not just the page shown. */
export async function salesTotals(db: DB, filters: SalesFilters, today: string) {
  const live = sql`${salesOrders.status} <> 'cancelled'`;
  const [t] = await db
    .select({
      orders: sql<number>`count(*)::int`,
      totalCents: sql<number>`coalesce(sum(${salesOrders.totalCents}) filter (where ${live}), 0)::bigint`,
      toPick: sql<number>`(count(*) filter (where ${salesOrders.status} = 'confirmed' and ${salesOrders.fulfilment} = 'new'))::int`,
      unpaid: sql<number>`(count(*) filter (where ${salesOrders.paymentStatus} = 'unpaid' and ${live}))::int`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(salesWhere(filters, today));
  // A sum past 32 bits comes back from Postgres as text.
  return { ...t, totalCents: Number(t.totalCents) };
}
