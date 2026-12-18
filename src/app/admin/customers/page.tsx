import { and, asc, count, max, ne, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { PIPELINE, requireUser } from "@/lib/auth/dal";
import { loginsByShop } from "@/lib/customer-account";
import { getDb } from "@/lib/db";
import { customers, orders, salesOrders } from "@/lib/db/schema";
import { CustomersClient } from "./customers-client";
import { dueSql } from "@/lib/sale-payments";
import { owesTooMuch } from "@/lib/holds";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";

export const metadata: Metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { filter } = await searchParams;
  // Sales staff see the customers too, without changing them.
  const me = await requireUser(PIPELINE);
  const db = await getDb();
  const today = todayIn((await getSettings(db)).timezone);
  const [rows, logins, counts, sales] = await Promise.all([
    db.select().from(customers).orderBy(asc(customers.approved), asc(customers.name)),
    loginsByShop(db),
    db.select({ customerId: orders.customerId, n: count() }).from(orders).groupBy(orders.customerId),
    db
      .select({
        customerId: salesOrders.customerId,
        spend90: sql<number>`coalesce(sum(${salesOrders.totalCents}) filter (where ${salesOrders.createdAt} > now() - interval '90 days'), 0)::int`,
        unpaid: sql<number>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid'), 0)::int`,
        overdue: sql<number>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid' and ${salesOrders.dueDate} < ${today}), 0)::int`,
        lastOrder: max(salesOrders.createdAt),
      })
      .from(salesOrders)
      .where(and(ne(salesOrders.status, "cancelled")))
      .groupBy(salesOrders.customerId),
  ]);
  return (
    <CustomersClient
      isAdmin={me.role === "admin"}
      sales={me.role === "sales"}
      startFilter={typeof filter === "string" ? filter : undefined}
      customers={rows.map((c) => ({
        ...c,
        createdAt: undefined,
        login: logins.get(c.id) ?? null,
        orderCount: counts.find((x) => x.customerId === c.id)?.n ?? 0,
        spend90Cents: sales.find((x) => x.customerId === c.id)?.spend90 ?? 0,
        unpaidCents: sales.find((x) => x.customerId === c.id)?.unpaid ?? 0,
        overdueCents: sales.find((x) => x.customerId === c.id)?.overdue ?? 0,
        held: c.heldAt !== null,
        owes: owesTooMuch({
          creditLimitCents: c.creditLimitCents,
          unpaidCents: sales.find((x) => x.customerId === c.id)?.unpaid ?? 0,
          overdueCents: sales.find((x) => x.customerId === c.id)?.overdue ?? 0,
        }),
        lastOrderAt: sales.find((x) => x.customerId === c.id)?.lastOrder?.toISOString() ?? null,
      }))}
    />
  );
}
