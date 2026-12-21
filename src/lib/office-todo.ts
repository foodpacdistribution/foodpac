import "server-only";
import { sql } from "drizzle-orm";
import type { DB } from "./db";
import { customers, deliveryDockets, enquiries, priceMatches, salesOrderItems, salesOrders, shippedInvoices } from "./db/schema";
import { WAITING_DAYS } from "./docket-stock";
import { dueSql } from "./sale-payments";
import { finalToEmail, overdueOrders } from "./sales-list";

export type OfficeTodo = { approvals: number; enquiries: number; priceMatches: number; toConfirm: number; backReady: number; toEmail: number; overdue: number; overdueCents: number; toXero: number; stockToMatch: number };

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
      // Back orders with something in stock to send (all of it, or part: the rest splits off again).
      backReady: sql<number>`(count(*) filter (where ${salesOrders.status} = 'back_order' and exists (select 1 from ${salesOrderItems} i where i.sales_order_id = ${salesOrders.id} and i.backorder_qty < i.qty)))::int`,
      toEmail: sql<number>`(count(*) filter (where ${finalToEmail()}))::int`,
      overdue: sql<number>`(count(*) filter (where ${overdue}))::int`,
      overdueCents: sql<string>`coalesce(sum(${dueSql}) filter (where ${overdue}), 0)`,
      toXero: sql<number>`(count(*) filter (where ${live} and ${salesOrders.invoiceStatus} = 'final' and ${salesOrders.xeroExportedAt} is null))::int`,
      // Driver invoices whose goods couldn't come off stock by themselves (lib/docket-stock).
      stockToMatch: sql<number>`(select count(distinct coalesce(d.stock_ref, d.id::text))::int from ${deliveryDockets} d where d.stock_status = 'waiting' and d.added_at > now() - interval '${sql.raw(String(WAITING_DAYS))} days' and not exists (select 1 from ${shippedInvoices} s where s.invoice_number = d.stock_ref))`,
    })
    .from(salesOrders);
  // A sum comes back from Postgres as text.
  return { ...r, overdueCents: Number(r.overdueCents) };
}
