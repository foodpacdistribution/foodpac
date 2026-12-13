import { Receipt } from "lucide-react";
import { translatedTitle } from "@/lib/i18n/server";
import Link from "@/components/link";
import { requireShopper } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { listSalesOrders } from "./data";
import { SalesOrderList } from "./list";
import { T } from "@/components/i18n";

export const generateMetadata = translatedTitle("My orders");

/** Orders on one page; older ones are a tap away. */
const PAGE = 30;

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireShopper();
  const sp = await searchParams;
  const month = typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : "";
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const db = await getDb();
  const { timezone } = await getSettings(db);
  // One more than a page, to know whether there are older ones.
  const found = user.customerId ? await listSalesOrders(db, user.customerId, PAGE + 1, { offset: (page - 1) * PAGE, month: month || undefined, tz: timezone }) : [];
  const rows = found.slice(0, PAGE);
  const older = found.length > PAGE;
  const href = (p: number) => `/portal/orders?${new URLSearchParams({ ...(month && { month }), ...(p > 1 && { page: String(p) }) })}`;
  const pager = "inline-flex h-10 items-center rounded-md border border-leaf-950/15 bg-white px-4 text-sm font-semibold";

  return (
    <>
      <h1 className="font-display text-2xl font-semibold tracking-tight"><T>{"My orders"}</T></h1>
      <p className="mt-1 text-sm text-leaf-900/60"><T>{"Everything you've ordered online, with payment and delivery status."}</T></p>
      {(rows.length > 0 || month || page > 1) && (
        // Any month's orders, back to the first.
        <form action="/portal/orders" className="mt-4 flex flex-wrap items-end gap-2">
          <label className="text-xs text-leaf-900/60">
            <T>{"Month ordered"}</T>
            <input type="month" name="month" defaultValue={month} className="mt-0.5 block h-10 rounded-md border border-leaf-950/15 bg-white px-3 text-sm text-leaf-950" />
          </label>
          <button className="h-10 rounded-md bg-leaf-800 px-4 text-sm font-semibold text-white"><T>{"Show"}</T></button>
          {month && (
            <Link href="/portal/orders" className="inline-flex h-10 items-center px-2 text-sm font-medium text-leaf-800 underline underline-offset-4">
              <T>{"All orders"}</T>
            </Link>
          )}
        </form>
      )}
      {rows.length === 0 ? (
        <div className="mt-8 rounded-3xl border border-dashed border-leaf-950/15 bg-white px-6 py-14 text-center">
          <Receipt className="mx-auto size-10 text-leaf-700/60" />
          <p className="mt-3 font-semibold">{month || page > 1 ? <T>{"No orders in this month"}</T> : <T>{"No orders yet"}</T>}</p>
          <Link href={month || page > 1 ? "/portal/orders" : "/products"} className="mt-4 inline-flex h-10 items-center rounded-md bg-leaf-800 px-5 text-sm font-semibold text-white">
            {month || page > 1 ? <T>{"All orders"}</T> : <T>{"Start shopping"}</T>}
          </Link>
        </div>
      ) : (
        <>
          <SalesOrderList rows={rows} />
          {(page > 1 || older) && (
            <nav className="mt-4 flex justify-between gap-2">
              {page > 1 ? <Link href={href(page - 1)} className={pager}>← <T>{"Newer orders"}</T></Link> : <span />}
              {older && <Link href={href(page + 1)} className={pager}><T>{"Older orders"}</T> →</Link>}
            </nav>
          )}
        </>
      )}
    </>
  );
}
