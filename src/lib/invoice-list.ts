import "server-only";
import { and, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, salesOrders } from "./db/schema";
import { orderNoSearch } from "./doc-numbers";
import { invoiceDaySql } from "./invoices";
import { dueSql, notAwaitingCard } from "./sale-payments";

// The Invoices page: every tax invoice (all customers, or one), to look through and download.

/** Invoices on one page of the list. */
export const INVOICE_PAGE = 50;
/** Most invoices in one download (a zip of PDFs). */
export const MAX_DOWNLOAD = 200;

export type InvoiceFilters = { customer?: string; q: string; from?: string; to?: string; status: "all" | "unpaid" | "paid" };

/** The list's filters from the page address; anything unexpected is left out. */
export function invoiceFilters(sp: Record<string, string | string[] | undefined>): InvoiceFilters {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(one(k)) ? one(k) : undefined);
  const status = one("status");
  return {
    customer: /^[0-9a-f-]{36}$/i.test(one("customer")) ? one("customer") : undefined,
    q: one("q").trim().slice(0, 100),
    from: date("from"),
    to: date("to"),
    status: status === "unpaid" || status === "paid" ? status : "all",
  };
}

/** Needs `customers` joined. Filters by the invoice date (a day in the business's timezone). */
export function invoiceWhere(f: InvoiceFilters, timeZone: string) {
  const like = `%${f.q.replace(/[%_\\]/g, "")}%`;
  // INV-10034, SO-10034 or the old FP-10034 all find the same order.
  const number = `%${orderNoSearch(f.q).replace(/[%_\\]/g, "")}%`;
  const day = invoiceDaySql(timeZone);
  return and(
    eq(salesOrders.invoiceStatus, "final"),
    ne(salesOrders.status, "cancelled"),
    f.customer ? eq(salesOrders.customerId, f.customer) : undefined,
    f.q ? or(ilike(salesOrders.number, number), ilike(customers.name, like), ilike(customers.code, like)) : undefined,
    f.from ? sql`${day} >= ${f.from}` : undefined,
    f.to ? sql`${day} <= ${f.to}` : undefined,
    f.status === "unpaid" ? eq(salesOrders.paymentStatus, "unpaid") : f.status === "paid" ? ne(salesOrders.paymentStatus, "unpaid") : undefined,
  );
}

/**
 * What's been paid on an invoice: payments plus store credit, or all of it once it's marked paid
 * (a card order, or one settled some other way).
 */
export const paidSql = sql<number>`(case when ${salesOrders.paymentStatus} = 'paid' then ${salesOrders.totalCents} else least(${salesOrders.totalCents}, ${salesOrders.paidCents} + ${salesOrders.creditAppliedCents}) end)::int`;

/** Newest first; the number settles ties so pages don't overlap. */
export async function listInvoices(db: DB, f: InvoiceFilters, timeZone: string, page = 1, size = INVOICE_PAGE) {
  return db
    .select({
      id: salesOrders.id,
      number: salesOrders.number,
      deliveryOrderId: salesOrders.deliveryOrderId,
      customerId: customers.id,
      customer: customers.name,
      code: customers.code,
      issued: invoiceDaySql(timeZone),
      dueDate: salesOrders.dueDate,
      totalCents: salesOrders.totalCents,
      creditAppliedCents: salesOrders.creditAppliedCents,
      paidCents: paidSql,
      awaitingCard: sql<boolean>`not (${notAwaitingCard()})`,
      dueCents: sql<number>`(case when ${salesOrders.paymentStatus} = 'unpaid' then ${dueSql} else 0 end)::int`,
      paymentStatus: salesOrders.paymentStatus,
      emailed: sql<boolean>`${salesOrders.invoiceSentAt} is not null`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(invoiceWhere(f, timeZone))
    .orderBy(desc(invoiceDaySql(timeZone)), desc(salesOrders.invoicedAt), desc(salesOrders.number))
    .limit(size)
    .offset((page - 1) * size);
}

/** How many invoices match, what they come to and what's still owing on them (every page). */
export async function invoiceTotals(db: DB, f: InvoiceFilters, timeZone: string) {
  const [t] = await db
    .select({
      count: sql<number>`count(*)::int`,
      totalCents: sql<string>`coalesce(sum(${salesOrders.totalCents}), 0)`,
      owingCents: sql<string>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid'), 0)`,
      paidCents: sql<string>`coalesce(sum(${paidSql}), 0)`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(invoiceWhere(f, timeZone));
  // Sums come back from Postgres as text.
  return { count: t.count, totalCents: Number(t.totalCents), owingCents: Number(t.owingCents), paidCents: Number(t.paidCents) };
}

export type InvoiceDay = { day: string; count: number; exGstCents: number; gstCents: number; totalCents: number; owingCents: number };

/**
 * Tax invoices per issue day from `from` to `to` (only days that have some), oldest first. The same
 * invoices as the Invoices page shows for that day, so a day's figures match its download.
 */
export async function invoicesByDay(db: DB, from: string, to: string, timeZone: string): Promise<InvoiceDay[]> {
  const rows = await db
    .select({
      day: invoiceDaySql(timeZone),
      count: sql<number>`count(*)::int`,
      gstCents: sql<string>`coalesce(sum(${salesOrders.gstCents}), 0)`,
      totalCents: sql<string>`coalesce(sum(${salesOrders.totalCents}), 0)`,
      owingCents: sql<string>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid'), 0)`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(invoiceWhere({ q: "", from, to, status: "all" }, timeZone))
    // By position: the timezone is a separate parameter in each copy of the expression.
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  // Sums come back from Postgres as text.
  return rows.map((r) => {
    const totalCents = Number(r.totalCents);
    const gstCents = Number(r.gstCents);
    return { day: r.day, count: r.count, exGstCents: totalCents - gstCents, gstCents, totalCents, owingCents: Number(r.owingCents) };
  });
}
