import { and, asc, desc, eq, lte, ne, sql } from "drizzle-orm";
import { AlertTriangle, BadgeDollarSign, Clock, Download, FileText, Hourglass, Receipt, Search, ShoppingBag, TrendingUp, UserPlus, X } from "lucide-react";
import type { Metadata } from "next";
import { LOW_STOCK } from "@/lib/stock";
import Link from "@/components/link";
import { btn, Card, CardHeader, cx, EmptyState, inputCls, PageHeader, Stat } from "@/components/ui";
import { T, Tx } from "@/components/i18n";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getT } from "@/lib/i18n/server";
import { productCosts, profitOf } from "@/lib/costs";
import { prettyDate, shiftDate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { customers, products, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { aud } from "@/lib/money";
import { newCustomerFunnel } from "@/lib/new-customers";
import { getSettings } from "@/lib/planning";
import { startOfDayIn, todayIn } from "@/lib/time";
import { DailyChart } from "./daily-chart";
import { RANGES, reportPeriod, type ReportSearch } from "@/lib/report-period";
import { dueSql } from "@/lib/sale-payments";
import { invoiceDaySql } from "@/lib/invoices";
import { invoicesByDay } from "@/lib/invoice-list";

export const metadata: Metadata = { title: "Sales Report" };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const db = await getDb();
  const s = await getSettings(db);
  const today = todayIn(s.timezone);
  const { from, to, days, preset } = reportPeriod(sp, today);
  const prevFrom = shiftDate(from, -days);
  const tz = s.timezone;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const productId = /^[0-9a-f-]{36}$/i.test(sp.product ?? "") ? sp.product! : null;

  // A sale counts on its tax invoice's date (not when it's delivered): the invoice date staff can
  // set, else the order day. Orders not confirmed yet and back orders have no tax invoice.
  const day = invoiceDaySql(tz);
  const live = and(ne(salesOrders.status, "cancelled"), eq(salesOrders.invoiceStatus, "final"));
  const between = (a: string, b: string) => and(live, sql`${day} >= ${a}`, sql`${day} <= ${b}`);
  const inPeriod = between(from, to);
  // Product search: every word in the line's name or code.
  const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
  const matches = and(...words.map((w) => sql`(${salesOrderItems.name} || ' ' || ${salesOrderItems.sku}) ilike ${`%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`));
  // Links keep the period and the search.
  const link = (over: Partial<ReportSearch>) => {
    const p = new URLSearchParams();
    const all: ReportSearch = { ...(preset ? { days: String(preset) } : { from, to }), q: q || undefined, product: productId ?? undefined, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `/admin/reports?${p}`;
  };

  const [daily, [prev], topProducts, topCustomers, [money], lowStock, sold, found, buyers] = await Promise.all([
    // The same invoices the Invoices page lists (and downloads) for each day.
    invoicesByDay(db, from, to, tz),
    db
      .select({ cents: sql<number>`coalesce(sum(${salesOrders.totalCents}), 0)::int`, orders: sql<number>`count(*)::int` })
      .from(salesOrders)
      .where(between(prevFrom, shiftDate(from, -1))),
    db
      .select({
        productId: sql<string | null>`(array_agg(${salesOrderItems.productId}))[1]`,
        sku: salesOrderItems.sku,
        name: salesOrderItems.name,
        qty: sql<number>`sum(${salesOrderItems.qty})::int`,
        cents: sql<number>`sum(${salesOrderItems.lineCents})::int`,
      })
      .from(salesOrderItems)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .where(inPeriod)
      .groupBy(salesOrderItems.sku, salesOrderItems.name)
      .orderBy(desc(sql`sum(${salesOrderItems.lineCents})`))
      .limit(8),
    db
      .select({ id: customers.id, name: customers.name, cents: sql<number>`sum(${salesOrders.totalCents})::int`, orders: sql<number>`count(*)::int` })
      .from(salesOrders)
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(inPeriod)
      .groupBy(customers.id, customers.name)
      .orderBy(desc(sql`sum(${salesOrders.totalCents})`))
      .limit(8),
    db
      .select({
        unpaid: sql<number>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid'), 0)::int`,
        unpaidCount: sql<number>`(count(*) filter (where ${salesOrders.paymentStatus} = 'unpaid'))::int`,
        overdue: sql<number>`coalesce(sum(${dueSql}) filter (where ${salesOrders.paymentStatus} = 'unpaid' and ${salesOrders.dueDate} < ${today}), 0)::int`,
        overdueCount: sql<number>`(count(*) filter (where ${salesOrders.paymentStatus} = 'unpaid' and ${salesOrders.dueDate} < ${today}))::int`,
      })
      .from(salesOrders)
      // Owed on tax invoices: an order still waiting for payment isn't owed yet.
      .where(live),
    db
      .select({ id: products.id, sku: products.sku, name: products.name, stock: products.stock })
      .from(products)
      .where(and(eq(products.active, true), lte(products.stock, LOW_STOCK)))
      .orderBy(asc(products.stock), asc(products.name))
      .limit(10),
    // Every line sold in the period, by customer, product and price: for profit and below-cost sales.
    db
      .select({
        customerId: salesOrders.customerId,
        customer: customers.name,
        productId: salesOrderItems.productId,
        name: salesOrderItems.name,
        unitPriceCents: salesOrderItems.unitPriceCents,
        qty: sql<number>`sum(${salesOrderItems.qty})::int`,
        cents: sql<number>`sum(${salesOrderItems.lineCents})::int`,
      })
      .from(salesOrderItems)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(inPeriod)
      .groupBy(salesOrders.customerId, customers.name, salesOrderItems.productId, salesOrderItems.name, salesOrderItems.unitPriceCents),
    // Products matching the search: what each sold in the period.
    words.length
      ? db
          .select({
            productId: sql<string | null>`(array_agg(${salesOrderItems.productId}))[1]`,
            sku: salesOrderItems.sku,
            name: salesOrderItems.name,
            qty: sql<number>`sum(${salesOrderItems.qty})::int`,
            cents: sql<number>`sum(${salesOrderItems.lineCents})::int`,
            invoices: sql<number>`count(distinct ${salesOrders.id})::int`,
            customers: sql<number>`count(distinct ${salesOrders.customerId})::int`,
          })
          .from(salesOrderItems)
          .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
          .where(and(inPeriod, matches))
          .groupBy(salesOrderItems.sku, salesOrderItems.name)
          .orderBy(desc(sql`sum(${salesOrderItems.lineCents})`))
          .limit(50)
      : Promise.resolve([]),
    // One product: who bought it in the period.
    productId
      ? db
          .select({
            id: customers.id,
            name: customers.name,
            product: sql<string>`max(${salesOrderItems.name})`,
            qty: sql<number>`sum(${salesOrderItems.qty})::int`,
            cents: sql<number>`sum(${salesOrderItems.lineCents})::int`,
            invoices: sql<number>`count(distinct ${salesOrders.id})::int`,
            last: sql<string>`max(${day})`,
          })
          .from(salesOrderItems)
          .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
          .innerJoin(customers, eq(customers.id, salesOrders.customerId))
          .where(and(inPeriod, eq(salesOrderItems.productId, productId)))
          .groupBy(customers.id, customers.name)
          .orderBy(desc(sql`sum(${salesOrderItems.lineCents})`))
      : Promise.resolve([]),
  ]);
  const [costs, funnel] = await Promise.all([
    productCosts(db, today, [...new Set(sold.map((l) => l.productId).filter((id): id is string => !!id))]),
    newCustomerFunnel(db, startOfDayIn(tz, from), startOfDayIn(tz, shiftDate(to, 1))),
  ]);
  const tr = await getT();
  const profit = profitOf(sold, costs);
  const profitBy = (key: (l: (typeof sold)[number]) => string) => {
    const groups = new Map<string, typeof sold>();
    for (const l of sold) groups.set(key(l), [...(groups.get(key(l)) ?? []), l]);
    return new Map([...groups].map(([k, ls]) => [k, profitOf(ls, costs)]));
  };
  const byProduct = profitBy((l) => l.productId ?? "");
  const byCustomer = profitBy((l) => l.customerId);
  // Sold for less than it costs us: by customer and product, worst loss first.
  const belowCost = sold
    .flatMap((l) => {
      const c = l.productId ? costs.get(l.productId) : undefined;
      return c && l.unitPriceCents < c.cents ? [{ ...l, costCents: c.cents, lossCents: Math.round((c.cents - l.unitPriceCents) * l.qty) }] : [];
    })
    .sort((a, b) => b.lossCents - a.lossCents);
  const uncostedPct = profit.soldCents + profit.uncostedCents > 0 ? Math.round((profit.uncostedCents / (profit.soldCents + profit.uncostedCents)) * 100) : 0;
  const pctNote = (pct: number | null) => (pct === null ? "" : pct < 0 ? " · below cost" : ` · ${pct}% margin`);

  // One bar per day, including days with no sales.
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const series = Array.from({ length: days }, (_, i) => {
    const d = shiftDate(from, i);
    return { day: d, cents: byDay.get(d)?.totalCents ?? 0, orders: byDay.get(d)?.count ?? 0 };
  });
  const sumOf = (k: "exGstCents" | "gstCents" | "owingCents") => daily.reduce((t, d) => t + d[k], 0);
  /** The Invoices page for some days, where they can be opened, printed and downloaded. */
  const invoicesHref = (a: string, b: string) => `/admin/invoices?${new URLSearchParams({ from: a, to: b })}`;
  const periodQuery = new URLSearchParams(preset ? { days: String(preset) } : { from, to });
  const total = series.reduce((t, d) => t + d.cents, 0);
  const orderCount = series.reduce((t, d) => t + d.orders, 0);
  const change = prev.cents > 0 ? Math.round(((total - prev.cents) / prev.cents) * 100) : null;
  const topMax = Math.max(1, ...topProducts.map((p) => p.cents));
  const custMax = Math.max(1, ...topCustomers.map((c) => c.cents));

  return (
    <>
      <PageHeader
        title={<T>{"Sales Report"}</T>}
        subtitle={<T>{"Sales by tax invoice: an order counts on the day its invoice is issued. Best sellers, top customers and money owed. Cancelled orders are left out."}</T>}
      />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="flex gap-1">
          {RANGES.map((d) => (
            <Link key={d} href={link({ days: String(d), from: undefined, to: undefined })} className={btn(d === preset ? "primary" : "secondary", "sm")}>
              <T vars={{ n: d }}>{"{n} days"}</T>
            </Link>
          ))}
        </div>
        {/* Any period, from–to. Keeps the product search. */}
        <form action="/admin/reports" className="flex flex-wrap items-end gap-2">
          {q && <input type="hidden" name="q" value={q} />}
          {productId && <input type="hidden" name="product" value={productId} />}
          <label className="text-xs text-slate-500">
            <T>{"From"}</T>
            <input type="date" name="from" defaultValue={from} max={today} required className={cx(inputCls, "mt-0.5 h-8 py-0 text-sm")} />
          </label>
          <label className="text-xs text-slate-500">
            <T>{"to"}</T>
            <input type="date" name="to" defaultValue={to} className={cx(inputCls, "mt-0.5 h-8 py-0 text-sm")} />
          </label>
          <button className={btn(preset ? "secondary" : "primary", "sm")}>
            <T>{"Show"}</T>
          </button>
        </form>
        <p className="ml-auto text-xs text-slate-500 tabular-nums">
          <Tx>{`${prettyDate(from)} – ${prettyDate(to)}`}</Tx>
        </p>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={<T>{"Sales value"}</T>}
          value={aud(total)}
          icon={TrendingUp}
          tone="green"
          hint={change === null ? <T>{"No sales in the period before"}</T> : <T vars={{ pct: `${change > 0 ? "+" : ""}${change}%` }}>{"{pct} vs the period before"}</T>}
        />
        <Stat label={<T>{"Invoices"}</T>} value={orderCount} icon={ShoppingBag} hint={<T vars={{ n: prev.orders }}>{"{n} in the period before"}</T>} />
        <Stat label={<T>{"Average invoice"}</T>} value={aud(orderCount ? Math.round(total / orderCount) : 0)} icon={Receipt} tone="violet" />
        <Stat
          label={<T>{"Unpaid"}</T>}
          value={aud(money.unpaid)}
          icon={money.overdue > 0 ? AlertTriangle : Clock}
          tone={money.overdue > 0 ? "red" : "amber"}
          hint={money.overdueCount > 0 ? <T vars={{ n: money.overdueCount, amount: aud(money.overdue) }}>{"{n} overdue · {amount}"}</T> : <T vars={{ n: money.unpaidCount }}>{"{n} invoices open, none overdue"}</T>}
        />
      </div>

      <Card className="mb-4">
        <CardHeader title={<T>{"Sales per day"}</T>} subtitle={<T>{"Including GST, by the day the tax invoice was issued. Hover a bar for the figures."}</T>} />
        {total === 0 ? (
          <EmptyState icon={BadgeDollarSign} title={<T>{"No sales in this period"}</T>}>
            <T>{"An order counts here once it's confirmed and its tax invoice is issued."}</T>
          </EmptyState>
        ) : (
          <DailyChart series={series} today={today} />
        )}
      </Card>

      {daily.length > 0 && (
        <Card className="mb-4">
          <CardHeader
            title={<T>{"Invoices per day"}</T>}
            subtitle={<T>{"Each day's tax invoices: how many and what they come to. Open a day to see, print or download its invoices; the totals match."}</T>}
            action={
              <span className="flex flex-wrap gap-1.5">
                <Link href={invoicesHref(from, to)} className={btn("secondary", "sm")}>
                  <FileText className="size-3.5" /> <T>{"All invoices in this period"}</T>
                </Link>
                <a href={`/admin/reports/days?${periodQuery}`} className={btn("secondary", "sm")}>
                  <Download className="size-3.5" /> <T>{"Download CSV"}</T>
                </a>
              </span>
            }
          />
          <div className="max-h-[28rem] overflow-auto border-t border-line">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-medium"><T>{"Invoice date"}</T></th>
                  <th className="px-2 py-2 text-right font-medium"><T>{"Invoices"}</T></th>
                  <th className="px-2 py-2 text-right font-medium"><T>{"Ex GST"}</T></th>
                  <th className="px-2 py-2 text-right font-medium"><T>{"GST"}</T></th>
                  <th className="px-2 py-2 text-right font-medium"><T>{"Total (inc GST)"}</T></th>
                  <th className="px-4 py-2 text-right font-medium"><T>{"Still owing"}</T></th>
                </tr>
              </thead>
              <tbody>
                {[...daily].reverse().map((d) => (
                  <tr key={d.day} className="border-t border-line hover:bg-slate-50">
                    <td className="px-4 py-2">
                      <Link href={invoicesHref(d.day, d.day)} className="font-medium text-blue-700 hover:underline">
                        <Tx>{prettyDate(d.day, { weekday: "short", day: "numeric", month: "short" })}</Tx>
                      </Link>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{d.count}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{aud(d.exGstCents)}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{aud(d.gstCents)}</td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">{aud(d.totalCents)}</td>
                    <td className={cx("px-4 py-2 text-right tabular-nums", d.owingCents > 0 ? "text-amber-700" : "text-slate-400")}>{aud(d.owingCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 border-t-2 border-line bg-slate-50 font-semibold">
                <tr>
                  <td className="px-4 py-2"><T>{"Total"}</T></td>
                  <td className="px-2 py-2 text-right tabular-nums">{orderCount}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{aud(sumOf("exGstCents"))}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{aud(sumOf("gstCents"))}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{aud(total)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{aud(sumOf("owingCents"))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}

      <Card className="mb-4">
        <CardHeader
          title={<T>{"Gross profit"}</T>}
          subtitle={<T>{"Goods sold ex GST, less what they cost us (average cost of goods received, else the cost on the product). Delivery fees and credit left out."}</T>}
        />
        <dl className="grid grid-cols-2 gap-2 px-4 pb-4 lg:grid-cols-4">
          {[
            ["Goods sold (ex GST)", aud(profit.soldCents), "text-slate-900"],
            ["Cost of goods", aud(profit.costCents), "text-slate-900"],
            ["Gross profit", aud(profit.profitCents), profit.profitCents < 0 ? "text-red-600" : "text-emerald-700"],
            ["Margin", profit.marginPct === null ? "—" : `${profit.marginPct}%`, "text-slate-900"],
          ].map(([label, value, tone]) => (
            <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
              <dt className="text-xs text-slate-500"><Tx>{label}</Tx></dt>
              <dd className={cx("mt-0.5 text-lg font-semibold tabular-nums", tone)}>{value}</dd>
            </div>
          ))}
        </dl>
        {profit.uncostedCents > 0 && (
          <p className="mx-4 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="size-3.5 shrink-0" />
            <T vars={{ amount: aud(profit.uncostedCents), pct: uncostedPct }}>{"{amount} of sales ({pct}%) is on products with no cost yet, so it's left out of the margin."}</T>
            <Link href="/admin/products" className="font-medium text-amber-950 underline">
              <T>{"Add costs to products"}</T>
            </Link>
          </p>
        )}
      </Card>

      {belowCost.length > 0 && (
        <Card className="mb-4 border-red-200">
          <CardHeader
            title={<span className="text-red-800"><T>{"Sold below cost"}</T></span>}
            subtitle={<T>{"Prices lower than what the product costs us. Check the customer's price list."}</T>}
          />
          <ul className="divide-y divide-line border-t border-line">
            {belowCost.slice(0, 12).map((l) => (
              <li key={`${l.customerId}:${l.productId}:${l.unitPriceCents}`}>
                <Link href={`/admin/customers/${l.customerId}/prices`} className="flex items-center gap-3 px-4 py-2 text-sm hover:bg-red-50/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-slate-900">{l.name}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {l.customer} · <T vars={{ n: l.qty, price: aud(l.unitPriceCents), cost: aud(Math.round(l.costCents)) }}>{"{n} at {price}, cost {cost}"}</T>
                    </span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-red-600">−{aud(l.lossCents)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mb-4">
        <CardHeader title={<T>{"Product sales"}</T>} subtitle={<T>{"Look up any product: how much of it was invoiced in this period, and to whom."}</T>} />
        <form action="/admin/reports" className="flex flex-wrap gap-2 px-4 pb-3">
          {preset ? (
            <input type="hidden" name="days" value={preset} />
          ) : (
            <>
              <input type="hidden" name="from" value={from} />
              <input type="hidden" name="to" value={to} />
            </>
          )}
          <label className="relative min-w-0 flex-1 sm:max-w-sm">
            <span className="sr-only"><T>{"Product name or code"}</T></span>
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
            <input type="search" name="q" defaultValue={q} placeholder={tr("Product name or code")} className={cx(inputCls, "pl-9")} />
          </label>
          <button className={btn("secondary")}><T>{"Search"}</T></button>
          {(q || productId) && (
            <Link href={link({ q: undefined, product: undefined })} className={btn("ghost")}>
              <X className="size-4" /> <T>{"Clear"}</T>
            </Link>
          )}
        </form>
        {words.length > 0 &&
          (found.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-slate-500"><T vars={{ q }}>{"No product matching “{q}” was invoiced in this period."}</T></p>
          ) : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium"><T>{"Product"}</T></th>
                    <th className="px-2 py-2 text-right font-medium"><T>{"Units"}</T></th>
                    <th className="px-2 py-2 text-right font-medium"><T>{"Invoices"}</T></th>
                    <th className="px-2 py-2 text-right font-medium"><T>{"Customers"}</T></th>
                    <th className="px-2 py-2 text-right font-medium"><T>{"Margin"}</T></th>
                    <th className="px-4 py-2 text-right font-medium"><T>{"Sales value"}</T></th>
                  </tr>
                </thead>
                <tbody>
                  {found.map((p) => {
                    const margin = p.productId && costs.has(p.productId) ? (byProduct.get(p.productId)?.marginPct ?? null) : null;
                    const open = !!p.productId && p.productId === productId;
                    return (
                      <tr key={`${p.sku}:${p.name}`} className={cx("border-t border-line", open && "bg-blue-50/50")}>
                        <td className="px-4 py-2">
                          {p.productId ? (
                            <Link href={link({ product: open ? undefined : p.productId })} className="font-medium text-blue-700 hover:underline">
                              {p.name}
                            </Link>
                          ) : (
                            p.name
                          )}
                          <span className="block text-xs text-slate-500">{p.sku}</span>
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">{p.qty}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{p.invoices}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{p.customers}</td>
                        <td className={cx("px-2 py-2 text-right tabular-nums", margin !== null && margin < 0 ? "text-red-600" : "text-slate-600")}>{margin === null ? "—" : `${margin}%`}</td>
                        <td className="px-4 py-2 text-right font-semibold tabular-nums">{aud(p.cents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        {productId &&
          (buyers.length === 0 ? (
            <p className="border-t border-line px-4 py-3 text-sm text-slate-500"><T>{"This product wasn't invoiced in this period."}</T></p>
          ) : (
            <div className="border-t border-line px-4 py-3">
              <p className="mb-2 text-sm font-semibold text-slate-900"><T vars={{ name: buyers[0].product }}>{"Who bought {name}"}</T></p>
              <ul className="divide-y divide-line text-sm">
                {buyers.map((b) => (
                  <li key={b.id} className="flex items-center gap-3 py-1.5">
                    <Link href={`/admin/customers/${b.id}`} className="min-w-0 flex-1 truncate hover:text-blue-700 hover:underline">
                      {b.name}
                    </Link>
                    <span className="shrink-0 text-xs text-slate-500 tabular-nums">
                      {[
                        tr(b.qty === 1 ? "{n} unit" : "{n} units", { n: b.qty }),
                        tr(b.invoices === 1 ? "{n} invoice" : "{n} invoices", { n: b.invoices }),
                        tr("last {date}", { date: tr(prettyDate(b.last, { day: "numeric", month: "short" })) }),
                      ].join(" · ")}
                    </span>
                    <span className="w-24 shrink-0 text-right font-semibold tabular-nums">{aud(b.cents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={<T>{"Best sellers"}</T>} subtitle={<T>{"By sales value in this period"}</T>} />
          {topProducts.length === 0 ? (
            <p className="p-4 text-sm text-slate-500"><T>{"Nothing sold yet."}</T></p>
          ) : (
            <RankList
              rows={topProducts.map((p) => ({
                key: p.sku,
                label: p.name,
                sub: <Tx>{`${p.sku} · ${p.qty} units${pctNote(p.productId && costs.has(p.productId) ? (byProduct.get(p.productId)?.marginPct ?? null) : null)}`}</Tx>,
                cents: p.cents,
              }))}
              max={topMax}
            />
          )}
        </Card>
        <Card>
          <CardHeader title={<T>{"Top customers"}</T>} subtitle={<T>{"By sales value in this period"}</T>} />
          {topCustomers.length === 0 ? (
            <p className="p-4 text-sm text-slate-500"><T>{"No orders yet."}</T></p>
          ) : (
            <RankList
              rows={topCustomers.map((c) => ({
                key: c.id,
                label: c.name,
                sub: (
                  <>
                    <T vars={{ n: c.orders }}>{c.orders === 1 ? "{n} order" : "{n} orders"}</T>
                    {(() => {
                      const p = byCustomer.get(c.id);
                      return p && p.soldCents > 0 ? <Tx>{` · ${aud(p.profitCents)} gross profit${pctNote(p.marginPct)}`}</Tx> : null;
                    })()}
                  </>
                ),
                cents: c.cents,
              }))}
              max={custMax}
            />
          )}
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader
            title={<T>{"Running low"}</T>}
            subtitle={<T vars={{ n: LOW_STOCK }}>{"Products in the shop with {n} or fewer left"}</T>}
            action={
              <Link href="/admin/products" className="text-xs font-medium text-blue-700 hover:underline">
                <T>{"Products & Stock"}</T> →
              </Link>
            }
          />
          {lowStock.length === 0 ? (
            <p className="p-4 text-sm text-slate-500"><T>{"Everything is well stocked."}</T></p>
          ) : (
            <ul className="grid grid-cols-1 divide-y divide-line border-t border-line sm:grid-cols-2 sm:divide-y-0">
              {lowStock.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm sm:border-b sm:border-line">
                  <span className="min-w-0">
                    <span className="block truncate text-slate-900">{p.name}</span>
                    <span className="text-xs text-slate-500">{p.sku}</span>
                  </span>
                  <span className={cx("shrink-0 font-semibold tabular-nums", p.stock <= 0 ? "text-red-600" : "text-amber-700")}>
                    {p.stock <= 0 ? <T>{"Sold out"}</T> : <T vars={{ n: p.stock }}>{"{n} left"}</T>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader
            title={<T>{"New customers"}</T>}
            subtitle={<T>{"Accounts opened in this period: how many can order and how many have. Website sign-ups are counted from 17 Nov 2026."}</T>}
          />
          <dl className="grid grid-cols-2 gap-2 px-4 lg:grid-cols-4">
            {(
              [
                ["Accounts opened", funnel.opened, funnel.online ? `${funnel.online} signed up on the website` : null],
                ["Can order", funnel.approved, funnel.daysToApproval !== null ? `approved in ${dayCount(funnel.daysToApproval)} (median)` : null],
                ["Have ordered", funnel.ordered, funnel.opened ? `${Math.round((funnel.ordered / funnel.opened) * 100)}% of new accounts` : null],
                ["Days to first order", funnel.daysToFirstOrder === null ? "—" : dayCount(funnel.daysToFirstOrder), funnel.ordered ? "median" : null],
              ] as const
            ).map(([label, value, hint]) => (
              <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
                <dt className="text-xs text-slate-500"><Tx>{label}</Tx></dt>
                <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900"><Tx>{String(value)}</Tx></dd>
                {hint && <dd className="text-[11px] text-slate-500"><Tx>{hint}</Tx></dd>}
              </div>
            ))}
          </dl>
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Hourglass className="size-4 text-amber-600" /> <T vars={{ n: funnel.waiting.length }}>{"Waiting for approval ({n})"}</T>
              </p>
              {funnel.waiting.length === 0 ? (
                <p className="mt-1 text-xs text-slate-500"><T>{"Nobody is waiting. Sign-ups get an email as soon as they're approved."}</T></p>
              ) : (
                <ul className="mt-1.5 divide-y divide-line text-sm">
                  {funnel.waiting.slice(0, 6).map((c) => (
                    <li key={c.id}>
                      <Link href={`/admin/customers/${c.id}`} className="flex justify-between gap-3 py-1.5 hover:text-blue-700">
                        <span className="truncate">{c.name}</span>
                        <span className={cx("shrink-0 text-xs tabular-nums", c.days >= 1 ? "font-semibold text-red-600" : "text-slate-500")}>
                          <Tx>{c.days === 0 ? "today" : `${c.days} days`}</Tx>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <UserPlus className="size-4 text-blue-600" /> <T>{"Can order, haven't yet"}</T>
              </p>
              {funnel.noOrder.length === 0 ? (
                <p className="mt-1 text-xs text-slate-500"><T>{"Every new account from the last two months has ordered."}</T></p>
              ) : (
                <ul className="mt-1.5 divide-y divide-line text-sm">
                  {funnel.noOrder.map((c) => (
                    <li key={c.id}>
                      <Link href={`/admin/customers/${c.id}`} className="flex justify-between gap-3 py-1.5 hover:text-blue-700">
                        <span className="truncate">{c.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-slate-500"><Tx>{c.days === 0 ? "today" : `${c.days} days`}</Tx></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {funnel.reminders.sent > 0 && (
            <p className="mx-4 mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <T vars={{ sent: funnel.reminders.sent, ordered: funnel.reminders.ordered }}>{"Reorder reminders: {sent} sent, {ordered} ordered within a week."}</T>
            </p>
          )}
        </Card>
      </div>
    </>
  );
}

/** "under a day", "1 day", "3 days" from a number of days. */
const dayCount = (d: number) => (d < 1 ? "under a day" : Math.round(d) === 1 ? "1 day" : `${Math.round(d)} days`);

/** Ranked bars: the label and value are text; the bar only shows the size. */
function RankList({ rows, max }: { rows: { key: string; label: string; sub: React.ReactNode; cents: number }[]; max: number }) {
  return (
    <ol className="space-y-3 px-4 pb-4">
      {rows.map((r, i) => (
        <li key={r.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">
              <span className="mr-1.5 text-xs tabular-nums text-slate-400">{i + 1}</span>
              <span className="text-slate-900">{r.label}</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums text-slate-900">{aud(r.cents)}</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-1.5 flex-1 rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.max(2, (r.cents / max) * 100)}%` }} />
            </div>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-500">{r.sub}</p>
        </li>
      ))}
    </ol>
  );
}
