import "server-only";
import { sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, enquiries, priceMatches, salesOrders } from "./db/schema";
import { dueSql } from "./sale-payments";
import { deliveredToInvoice, finalToEmail, overdueOrders } from "./sales-list";

export type OfficeTodo = { approvals: number; enquiries: number; priceMatches: number; toConfirm: number; toInvoice: number; toEmail: number; overdue: number; overdueCents: number; toXero: number };

/**
 * What's waiting on the office besides today's deliveries, for the dashboard. One query: the
 * dashboard already makes many, and each trip to the database is felt on every visit.
 */
export async function officeTodo(db: DB, today: string): Promise<OfficeTodo> {
  const live = sql`${salesOrders.status} <> 'cancelled'`;
  const overdue = overdueOrders(today);
  const [r] = await db
    .select({
      approvals: sql<number>`(select count(*)::int from ${customers} c where not c.approved and c.active)`,
      enquiries: sql<number>`(select count(*)::int from ${enquiries} e where e.status = 'new')`,
      priceMatches: sql<number>`(select count(*)::int from ${priceMatches} m where m.status = 'pending')`,
      toConfirm: sql<number>`(count(*) filter (where ${salesOrders.status} = 'pending'))::int`,
      toInvoice: sql<number>`(count(*) filter (where ${deliveredToInvoice()}))::int`,
      toEmail: sql<number>`(count(*) filter (where ${finalToEmail()}))::int`,
      overdue: sql<number>`(count(*) filter (where ${overdue}))::int`,
      overdueCents: sql<string>`coalesce(sum(${dueSql}) filter (where ${overdue}), 0)`,
      toXero: sql<number>`(count(*) filter (where ${live} and ${salesOrders.invoiceStatus} = 'final' and ${salesOrders.xeroExportedAt} is null))::int`,
    })
    .from(salesOrders);
  // A sum comes back from Postgres as text.
  return { ...r, overdueCents: Number(r.overdueCents) };
}
