import { eq, sql } from "drizzle-orm";
import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { amountDue, FULFILMENT, isPartPaid, PAYMENT_METHOD_LABEL, PAYMENT_STATUS, SALES_STATUS } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { toCsv } from "@/lib/product-import";
import { salesFilters, salesOrder, salesWhere } from "@/lib/sales-list";
import { todayIn } from "@/lib/time";

/** Every order the Sales Orders list matches (all pages), as a spreadsheet. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const db = await getDb();
  const today = todayIn((await getSettings(db)).timezone);
  const filters = salesFilters(Object.fromEntries(new URL(req.url).searchParams));
  const rows = await db
    .select({
      so: salesOrders,
      customer: customers.name,
      items: sql<number>`(select coalesce(sum(soi.qty), 0)::int from ${salesOrderItems} soi where soi.sales_order_id = ${salesOrders}.id)`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(salesWhere(filters, today))
    .orderBy(...salesOrder(filters.view));
  const csv = toCsv([
    ["Order", "Customer", "Delivery date", "Status", "Invoice", "Payment", "Payment method", "Due", "Warehouse", "Items", "Total (AUD)", "Store credit (AUD)", "Received (AUD)", "Due (AUD)"],
    ...rows.map(({ so, customer, items }) => [
      so.number,
      customer,
      so.deliveryDate,
      SALES_STATUS[so.status].label,
      so.invoiceStatus === "final" ? "Final" : "Proforma",
      isPartPaid(so) ? "Part paid" : PAYMENT_STATUS[so.paymentStatus].label,
      PAYMENT_METHOD_LABEL[so.paymentMethod],
      so.dueDate ?? "",
      FULFILMENT[so.fulfilment].label,
      items,
      ...[so.totalCents, so.creditAppliedCents, so.paidCents, so.status === "cancelled" || so.paymentStatus !== "unpaid" ? 0 : amountDue(so)].map((c) => (c / 100).toFixed(2)),
    ]),
  ]);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="foodpac-sales-${today}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
