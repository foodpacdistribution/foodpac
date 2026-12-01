import { and, eq, inArray } from "drizzle-orm";
import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { getT } from "@/lib/i18n/server";
import { printIds } from "@/lib/invoice-print";
import { pickListPdf } from "@/lib/pick-list-pdf";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";

/** The pick lists of the chosen confirmed orders (?ids=), one PDF, each order on its own page, in the order asked for. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const ids = printIds(new URL(req.url).searchParams.get("ids") ?? undefined);
  const db = await getDb();
  const found = ids.length
    ? await db
        .select({ so: salesOrders, customer: customers.name })
        .from(salesOrders)
        .innerJoin(customers, eq(customers.id, salesOrders.customerId))
        .where(and(eq(salesOrders.status, "confirmed"), inArray(salesOrders.id, ids)))
    : [];
  if (!found.length) return new Response("No confirmed orders to pick.", { status: 404 });
  const items = await db.select().from(salesOrderItems).where(inArray(salesOrderItems.salesOrderId, found.map((r) => r.so.id)));
  const place = new Map(ids.map((id, i) => [id, i]));
  const orders = found.sort((a, b) => place.get(a.so.id)! - place.get(b.so.id)!).map((r) => ({ ...r, items: items.filter((it) => it.salesOrderId === r.so.id) }));
  const name = orders.length === 1 ? `pick-list-${orders[0].so.number}` : `pick-lists-${todayIn((await getSettings(db)).timezone)}`;
  return new Response(await pickListPdf(db, orders, await getT()), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]+/g, "-")}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
