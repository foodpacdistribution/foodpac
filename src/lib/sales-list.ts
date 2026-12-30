import "server-only";
import { and, desc, eq, gte, ilike, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { shiftDate } from "./dates";
import type { DB } from "./db";
import { customers, salesOrders } from "./db/schema";
import { orderNoSearch } from "./doc-numbers";
import { notAwaitingCard } from "./sale-payments";
import { missedDelivery } from "./staff-orders";

// The Sales list: its views and search, shared by the page and its spreadsheet export.

export const SALES_VIEWS = ["open", "missed", "back", "email", "unpaid", "overdue", "all", "cancelled"] as const;
/** Orders on one page of the list. */
export const SALES_PAGE = 20;

export type SalesFilters = {
  view: (typeof SALES_VIEWS)[number];
  q: string;
  from?: string;
  to?: string;
  /** What the dates are: the delivery day (the default) or the day the order was placed. */
  by: "delivery" | "placed";
  /** Only this customer's orders. */
  customer?: string;
};

/** The list's view and search from the page address; anything unexpected is left out. */
export function salesFilters(sp: Record<string, string | string[] | undefined>): SalesFilters {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(one(k)) ? one(k) : undefined);
  return {
    view: SALES_VIEWS.find((v) => v === one("view")) ?? "open",
    q: one("q").trim().slice(0, 100),
    from: date("from"),
    to: date("to"),
    by: one("by") === "placed" ? "placed" : "delivery",
    customer: /^[0-9a-f-]{36}$/i.test(one("customer")) ? one("customer") : undefined,
  };
}

/** Still owing past their due date. */
export const overdueOrders = (today: string) => and(ne(salesOrders.status, "cancelled"), eq(salesOrders.paymentStatus, "unpaid"), lt(salesOrders.dueDate, today));

/** Tax invoices still owing and not emailed to the customer yet. */
export const finalToEmail = () =>
  and(ne(salesOrders.status, "cancelled"), eq(salesOrders.invoiceStatus, "final"), notAwaitingCard(), eq(salesOrders.paymentStatus, "unpaid"), isNull(salesOrders.invoiceSentAt));

/** Needs `customers` joined: the search covers the customer's name and code. `tz` is the business's, for the day an order was placed. */
export function salesWhere({ view, q, from, to, by, customer }: SalesFilters, today: string, tz = "Australia/Brisbane") {
  const placedOn = sql`(${salesOrders.createdAt} at time zone ${tz})::date`;
  return and(
    view === "open"
      ? // Back orders stay open whatever their day, until they're sent or cancelled.
        and(ne(salesOrders.status, "cancelled"), from ? undefined : or(gte(salesOrders.deliveryDate, shiftDate(today, -1)), missedDelivery(today), eq(salesOrders.status, "back_order")))
      : view === "missed"
        ? missedDelivery(today)
        : view === "back"
          ? eq(salesOrders.status, "back_order")
        : view === "unpaid"
          ? // A back order isn't invoiced yet, so nothing is owed on it.
            and(ne(salesOrders.status, "cancelled"), ne(salesOrders.status, "back_order"), eq(salesOrders.paymentStatus, "unpaid"))
          : view === "email"
            ? finalToEmail()
            : view === "overdue"
              ? overdueOrders(today)
              : view === "cancelled"
                ? eq(salesOrders.status, "cancelled")
                : undefined,
    q ? or(ilike(salesOrders.number, `%${orderNoSearch(q)}%`), ilike(customers.name, `%${q}%`), ilike(customers.code, q)) : undefined,
    customer ? eq(salesOrders.customerId, customer) : undefined,
    from ? (by === "placed" ? sql`${placedOn} >= ${from}::date` : gte(salesOrders.deliveryDate, from)) : undefined,
    to ? (by === "placed" ? sql`${placedOn} <= ${to}::date` : lte(salesOrders.deliveryDate, to)) : undefined,
  );
}

/** Newest orders first in every view; the number settles ties, so pages don't overlap. */
export function salesOrder() {
  return [desc(salesOrders.createdAt), desc(salesOrders.number)];
}

/** Totals over everything the list matches, not just the page shown. */
export async function salesTotals(db: DB, filters: SalesFilters, today: string, tz?: string) {
  const live = sql`${salesOrders.status} <> 'cancelled'`;
  const [t] = await db
    .select({
      orders: sql<number>`count(*)::int`,
      totalCents: sql<number>`coalesce(sum(${salesOrders.totalCents}) filter (where ${live}), 0)::bigint`,
      toPick: sql<number>`(count(*) filter (where ${salesOrders.status} = 'confirmed' and ${salesOrders.fulfilment} = 'new'))::int`,
      unpaid: sql<number>`(count(*) filter (where ${salesOrders.paymentStatus} = 'unpaid' and ${live} and ${salesOrders.status} <> 'back_order'))::int`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(salesWhere(filters, today, tz));
  // A sum past 32 bits comes back from Postgres as text.
  return { ...t, totalCents: Number(t.totalCents) };
}
