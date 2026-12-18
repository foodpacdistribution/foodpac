import { and, asc, eq, gte, inArray } from "drizzle-orm";
import type { Metadata } from "next";
import { PrintAllButton } from "@/components/print-invoices";
import { btn, Card } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { prettyDate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { customers, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { invoiceImages } from "@/lib/invoices";
import { pickRows } from "@/lib/pick-list";
import { T, Tx } from "@/components/i18n";

export const metadata: Metadata = { title: "Pick list" };

/**
 * Warehouse pick list: one list of what to take off the shelf, with photos, counted the way it was
 * bought (see pickRows). Each customer's share is on their invoice.
 * Chosen orders (?ids=), one delivery day (?date=), or by default everything not yet packed from
 * today on, since goods are usually picked the day before they go out. Locked customers' orders can't
 * ship, so they're named but left off, unless they were chosen.
 */
export default async function PickListPage({ searchParams }: { searchParams: Promise<{ ids?: string; date?: string }> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const ids = (sp.ids ?? "").split(",").filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 300);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : null;
  const db = await getDb();
  const today = todayIn((await getSettings(db)).timezone);
  const which = ids.length
    ? inArray(salesOrders.id, ids)
    : date
      ? eq(salesOrders.deliveryDate, date)
      : and(inArray(salesOrders.fulfilment, ["new", "picking"]), gte(salesOrders.deliveryDate, today));
  const found = await db
    .select({ so: salesOrders, customer: customers.name, heldAt: customers.heldAt })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.status, "confirmed"), which))
    .orderBy(asc(salesOrders.deliveryDate), asc(salesOrders.number));
  const locked = found.filter((r) => r.heldAt && r.so.fulfilment !== "loaded");
  const so = ids.length ? found : found.filter((r) => !locked.includes(r));
  const items = so.length
    ? await db.select().from(salesOrderItems).where(inArray(salesOrderItems.salesOrderId, so.map((r) => r.so.id))).orderBy(asc(salesOrderItems.sku))
    : [];
  const rows = pickRows(items);
  const images = await invoiceImages(db, rows);
  const one = so.length === 1 ? so[0] : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight"><T>{"Pick list"}</T></h1>
          {one ? (
            <>
              <p className="mt-1 text-base font-semibold">
                {one.so.number} · {one.customer}
              </p>
              <p className="text-sm text-slate-500">
                <Tx>{prettyDate(one.so.deliveryDate)}</Tx> · {one.so.address}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-500">
                <T vars={{ n: so.length }}>{"{n} confirmed orders"}</T>
                {!ids.length && (date ? <> · <T>{"delivery"}</T> <Tx>{prettyDate(date)}</Tx></> : <> · <T>{"still to pick, from today on"}</T></>)}
              </p>
              {so.length > 0 && <p className="mt-1 text-xs text-slate-500">{so.map((r) => `${r.so.number} ${r.customer}`).join(" · ")}</p>}
            </>
          )}
          {locked.length > 0 && (
            <p className="mt-1 text-xs font-medium text-red-700">
              <T>{ids.length ? "Account locked, can't ship until unlocked:" : "Left off, account locked:"}</T> {locked.map((r) => `${r.so.number} ${r.customer}`).join(" · ")}
            </p>
          )}
        </div>
        <PrintAllButton auto={false} className={btn("primary", "md", "no-print")} label="Print" />
      </div>
      <Card className="pick-list overflow-hidden">
        <table className="w-full text-sm">
          <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="w-8 py-2 pr-1 pl-3 sm:w-10 sm:px-4" />
              <th className="w-14 px-2 py-2" />
              <th className="px-2 py-2 font-medium"><T>{"Product"}</T></th>
              <th className="py-2 pr-3 pl-1 text-right sm:px-4 font-medium whitespace-nowrap"><T>{"Total to pick"}</T></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const img = r.productId ? images[r.productId] : undefined;
              return (
                <tr key={`${r.sku} ${r.unit}`} className="break-inside-avoid border-b border-line last:border-0">
                  <td className="py-1.5 pr-1 pl-3 sm:px-4">
                    <span className="block size-4 rounded border border-slate-400" />
                  </td>
                  <td className="px-2 py-1.5">
                    {img && (
                      // Plain <img>, loaded straight away, so it's there when the page is printed.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={img} alt="" width={48} height={48} loading="eager" className="size-12 max-w-none rounded bg-white object-contain ring-1 ring-slate-200 print:size-10" />
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    {r.name}
                  </td>
                  <td className="py-1.5 pr-3 pl-1 text-right sm:px-4 text-base font-semibold whitespace-nowrap tabular-nums">
                    {r.qty > 0 && (
                      <>
                        {r.qty} <Tx>{r.unit}</Tx>
                      </>
                    )}
                    {r.waiting > 0 && (
                      <span className="block text-xs font-medium text-red-600 max-sm:whitespace-normal print:whitespace-nowrap">
                        {r.waiting} <Tx>{r.unit}</Tx> <T>{"waiting for stock"}</T>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                  <T>{"Nothing to pick."}</T></td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
