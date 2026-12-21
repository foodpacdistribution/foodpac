import { and, asc, eq, gte, lte, ne, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { restoreDeliveries } from "@/lib/deliveries";
import { customers, drivers, orderDrafts, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { emailEnabled } from "@/lib/email";
import { getSettings } from "@/lib/planning";
import { deliveryStatuses } from "@/lib/portal";
import { SALES_PAGE, salesFilters, salesOrder, salesTotals, salesWhere } from "@/lib/sales-list";
import { missedDelivery } from "@/lib/staff-orders";
import { todayIn } from "@/lib/time";
import { isoWeekday, isRealDate, mondayOf, shiftDate } from "@/lib/dates";
import { MISSED_HIDDEN_COOKIE } from "./missed-banner";
import { SalesClient } from "./sales-client";
import { amountDue, isPartPaid } from "@/lib/money";

export const metadata: Metadata = { title: "Sales" };

export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireUser(STAFF);
  const sp = await searchParams;
  const filters = salesFilters(sp);
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const db = await getDb();
  const s = await getSettings(db);
  await restoreDeliveries(db, s.timezone);
  const today = todayIn(s.timezone);
  const todaySalesQuery = db
    .select({ todaySales: sql<number>`coalesce(sum(${salesOrders.totalCents}), 0)::int` })
    .from(salesOrders)
    .where(and(ne(salesOrders.status, "cancelled"), gte(salesOrders.createdAt, sql`(${today}::timestamp at time zone ${s.timezone})`)));
  // The week the delivery-day buttons show: the one day being looked at, else ?week=, else this week (next week at the weekend).
  const oneDay = filters.by === "delivery" && filters.from && filters.from === filters.to ? filters.from : undefined;
  const weekParam = typeof sp.week === "string" && isRealDate(sp.week) ? sp.week : undefined;
  const weekStart = oneDay ? mondayOf(oneDay) : weekParam ? mondayOf(weekParam) : isoWeekday(today) >= 6 ? shiftDate(mondayOf(today), 7) : mondayOf(today);
  const weekQuery = db
    .select({ day: salesOrders.deliveryDate, n: sql<number>`count(*)::int` })
    .from(salesOrders)
    .where(and(ne(salesOrders.status, "cancelled"), gte(salesOrders.deliveryDate, weekStart), lte(salesOrders.deliveryDate, shiftDate(weekStart, 6))))
    .groupBy(salesOrders.deliveryDate);
  // Only one customer's orders: their name, for the filter's label.
  const [{ name: customerName = null } = {}] = filters.customer ? await db.select({ name: customers.name }).from(customers).where(eq(customers.id, filters.customer)).limit(1) : [];
  const rows = await db
    .select({
      so: salesOrders,
      customer: customers.name,
      heldAt: customers.heldAt,
      items: sql<number>`(select coalesce(sum(soi.qty), 0)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
      waiting: sql<number>`(select coalesce(sum(soi.backorder_qty), 0)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
      missed: sql<boolean>`coalesce(${missedDelivery(today)}, false)`,
      // The day it was placed, in the business's own timezone.
      orderedOn: sql<string>`to_char(${salesOrders.createdAt} at time zone ${s.timezone}, 'YYYY-MM-DD')`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(salesWhere(filters, today, s.timezone))
    .orderBy(...salesOrder())
    .limit(SALES_PAGE)
    .offset((page - 1) * SALES_PAGE);
  const [delivery, [{ todaySales }], [{ missedCount }], [{ backCount }], totals, driverRows, weekRows, [{ draftCount }]] = await Promise.all([
    deliveryStatuses(db, rows.map((r) => r.so.deliveryOrderId).filter((x): x is string => !!x)),
    todaySalesQuery,
    db.select({ missedCount: sql<number>`count(*)::int` }).from(salesOrders).where(missedDelivery(today)),
    db.select({ backCount: sql<number>`count(*)::int` }).from(salesOrders).where(eq(salesOrders.status, "back_order")),
    salesTotals(db, filters, today, s.timezone),
    db.select({ id: drivers.id, name: drivers.name }).from(drivers).where(eq(drivers.active, true)).orderBy(asc(drivers.name)),
    weekQuery,
    db.select({ draftCount: sql<number>`count(*)::int` }).from(orderDrafts),
  ]);
  // The shop's delivery weekdays, plus any other day that has orders on it (one moved there by hand).
  const perDay = new Map(weekRows.map((r) => [r.day, r.n]));
  const week = Array.from({ length: 7 }, (_, i) => shiftDate(weekStart, i))
    .filter((d) => s.deliveryDays.includes(isoWeekday(d)) || perDay.has(d))
    .map((d) => ({ date: d, orders: perDay.get(d) ?? 0 }));

  // The red "missed their day" banner, closed by hand: it stays away until more orders miss their day.
  const missedHidden = Number((await cookies()).get(MISSED_HIDDEN_COOKIE)?.value) || 0;

  return (
    <SalesClient
      isAdmin={me.role === "admin"}
      drivers={driverRows}
      view={filters.view}
      filters={{ q: filters.q, from: filters.from ?? "", to: filters.to ?? "", by: filters.by === "placed" ? "placed" : "", customer: filters.customer ?? "" }}
      customerName={customerName}
      page={page}
      pageSize={SALES_PAGE}
      totals={totals}
      emailEnabled={emailEnabled()}
      today={today}
      todaySalesCents={todaySales}
      week={{ start: weekStart, days: week }}
      missedCount={missedCount}
      missedHidden={missedHidden}
      backCount={backCount}
      draftCount={draftCount}
      rows={rows.map(({ so, customer, heldAt, items, waiting, missed, orderedOn }) => ({
        id: so.id,
        number: so.number,
        customer,
        held: heldAt !== null,
        items,
        totalCents: so.totalCents,
        deliveryDate: so.deliveryDate,
        pickup: so.pickup,
        orderedOn,
        status: so.status,
        paymentStatus: so.paymentStatus,
        partPaid: isPartPaid(so),
        dueCents: amountDue(so),
        paymentMethod: so.paymentMethod,
        fulfilment: so.fulfilment,
        delivery: so.deliveryOrderId ? (delivery.get(so.deliveryOrderId)?.stage ?? null) : null,
        dueDate: so.dueDate,
        invoiceStatus: so.invoiceStatus,
        emailed: !!so.invoiceSentAt,
        waiting,
        missed,
      }))}
    />
  );
}
