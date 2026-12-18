import { ArrowLeft, Boxes, Download, PackageSearch, Receipt, Scale, Search, TrendingUp, X } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { T, Tx } from "@/components/i18n";
import Link from "@/components/link";
import { btn, Card, CardHeader, cx, EmptyState, inputCls, PageHeader, Stat } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { productCosts, profitOf } from "@/lib/costs";
import { prettyDate } from "@/lib/dates";
import { type DB, getDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { aud } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { buyersOf, inCartons, plainQty, productSales, productsSold, salesOverTime } from "@/lib/product-sales";
import { monthPeriod, RANGES, reportPeriod, type ReportSearch } from "@/lib/report-period";
import { todayIn } from "@/lib/time";
import { DailyChart } from "../reports/daily-chart";

export const metadata: Metadata = { title: "Product Sales" };

/** Invoice lines shown on the page; the CSV has them all. */
const MAX_LINES = 100;

type Period = ReturnType<typeof reportPeriod>;
type Href = (over: Partial<ReportSearch>) => string;

/**
 * How much of a product was sold in any period: pick the dates, then search for the product. One
 * product (?product=) shows its quantity, value, chart, customers and invoices; without one, every
 * product sold in the period.
 */
export default async function ProductSalesPage({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const db = await getDb();
  const tz = (await getSettings(db)).timezone;
  const today = todayIn(tz);
  const period = reportPeriod(sp, today);
  const { from, to, preset } = period;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const rows = sp.product ? [] : await productsSold(db, from, to, tz, q);
  // A search that can only mean one product opens it.
  const product = sp.product ?? (q && rows.length === 1 ? (rows[0].productId ?? undefined) : undefined);
  if (product && !/^[0-9a-f-]{36}$/i.test(product)) notFound();

  const href: Href = (over) => {
    const p = new URLSearchParams();
    const all: ReportSearch = { ...(preset ? { days: String(preset) } : { from, to }), q: q || undefined, product, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `/admin/product-sales?${p}`;
  };
  const tr = await getT();
  const months = [
    { label: "This month", ...monthPeriod(today, 0) },
    { label: "Last month", ...monthPeriod(today, 1) },
  ];

  return (
    <>
      <PageHeader
        title={<T>{"Product Sales"}</T>}
        subtitle={<T>{"How much of a product was sold in any period. A sale counts on the date of its tax invoice; cancelled orders are left out. Values are ex GST."}</T>}
      />

      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div className="flex flex-wrap gap-1">
          {RANGES.map((d) => (
            <Link key={d} href={href({ days: String(d), from: undefined, to: undefined })} className={btn(d === preset ? "primary" : "secondary", "sm")}>
              <T vars={{ n: d }}>{"{n} days"}</T>
            </Link>
          ))}
          {months.map((m) => (
            <Link key={m.label} href={href({ days: undefined, from: m.from, to: m.to })} className={btn(!preset && m.from === from && m.to === to ? "primary" : "secondary", "sm")}>
              <T>{m.label}</T>
            </Link>
          ))}
        </div>
        <form key={`${from}${to}`} action="/admin/product-sales" className="flex flex-wrap items-end gap-2">
          {q && <input type="hidden" name="q" value={q} />}
          {product && <input type="hidden" name="product" value={product} />}
          <label className="text-xs text-slate-500">
            <T>{"From"}</T>
            <input type="date" name="from" defaultValue={from} max={today} required className={cx(inputCls, "mt-0.5 h-8 py-0 text-sm")} />
          </label>
          <label className="text-xs text-slate-500">
            <T>{"to"}</T>
            <input type="date" name="to" defaultValue={to} className={cx(inputCls, "mt-0.5 h-8 py-0 text-sm")} />
          </label>
          <button className={btn("secondary", "sm")}>
            <T>{"Show"}</T>
          </button>
        </form>
        <p className="ml-auto text-xs text-slate-500 tabular-nums">
          <Tx>{`${prettyDate(from)} – ${prettyDate(to)}`}</Tx>
        </p>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form key={product ?? q} action="/admin/product-sales" className="flex w-full min-w-0 gap-2 sm:w-auto sm:max-w-lg sm:flex-1">
          {preset ? (
            <input type="hidden" name="days" value={preset} />
          ) : (
            <>
              <input type="hidden" name="from" value={from} />
              <input type="hidden" name="to" value={to} />
            </>
          )}
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">
              <T>{"Product name or code"}</T>
            </span>
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
            <input type="search" name="q" defaultValue={q} placeholder={tr("Product name or code")} className={cx(inputCls, "pl-9")} />
          </label>
          <button className={btn("primary")}>
            <T>{"Search"}</T>
          </button>
        </form>
        {(q || product) && (
          <Link href={href({ q: undefined, product: undefined })} className={btn("ghost")}>
            {product ? <ArrowLeft className="size-4" /> : <X className="size-4" />} <T>{"All products"}</T>
          </Link>
        )}
        <a href={href({}).replace("/admin/product-sales?", "/admin/product-sales/csv?")} className={cx(btn("secondary"), "ml-auto")}>
          <Download className="size-4" /> <T>{"Download CSV"}</T>
        </a>
      </div>

      {product ? <OneProduct db={db} id={product} period={period} tz={tz} today={today} /> : <AllProducts db={db} rows={rows} q={q} today={today} href={href} />}
    </>
  );
}

/** Every product sold in the period (or matching the search), to open one. */
async function AllProducts({ db, rows, q, today, href }: { db: DB; rows: Awaited<ReturnType<typeof productsSold>>; q: string; today: string; href: Href }) {
  const costs = await productCosts(db, today, rows.map((r) => r.productId).filter((x): x is string => !!x));
  if (!rows.length)
    return (
      <Card>
        <EmptyState icon={PackageSearch} title={<T>{q ? "No product found" : "No sales in this period"}</T>}>
          {q ? <T vars={{ q }}>{"Nothing matches “{q}”. Try part of the name, or the code."}</T> : <T>{"An order counts here once it's confirmed and its tax invoice is issued."}</T>}
        </EmptyState>
      </Card>
    );
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2.5 font-medium"><T>{"Product"}</T></th>
            <th className="px-2 py-2.5 text-right font-medium"><T>{"Quantity sold"}</T></th>
            <th className="px-2 py-2.5 text-right font-medium"><T>{"Invoices"}</T></th>
            <th className="px-2 py-2.5 text-right font-medium"><T>{"Customers"}</T></th>
            <th className="px-2 py-2.5 text-right font-medium"><T>{"Margin"}</T></th>
            <th className="px-4 py-2.5 text-right font-medium"><T>{"Sales value"}</T></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const margin = profitOf([r], costs).marginPct;
            const cartons = inCartons(r.qty, r);
            return (
              <tr key={r.productId ?? r.sku} className="border-b border-line last:border-0 hover:bg-slate-50/60">
                <td className="px-4 py-2.5">
                  {r.productId ? (
                    <Link href={href({ product: r.productId })} className="font-medium text-blue-700 hover:underline">
                      {r.name}
                    </Link>
                  ) : (
                    r.name
                  )}
                  <span className="block text-xs text-slate-500">{r.sku}</span>
                </td>
                <td className={cx("px-2 py-2.5 text-right tabular-nums", r.qty ? "font-semibold" : "text-slate-400")}>
                  {plainQty(r.qty)} <Tx>{r.unit}</Tx>
                  {cartons && <span className="block text-xs font-normal text-slate-500">{cartons}</span>}
                </td>
                <td className="px-2 py-2.5 text-right tabular-nums">{r.invoices}</td>
                <td className="px-2 py-2.5 text-right tabular-nums">{r.customers}</td>
                <td className={cx("px-2 py-2.5 text-right tabular-nums", margin !== null && margin < 0 ? "text-red-600" : "text-slate-600")}>{margin === null ? "—" : `${margin}%`}</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{aud(r.cents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

async function OneProduct({ db, id, period: { from, to, days }, tz, today }: { db: DB; id: string; period: Period; tz: string; today: string }) {
  const [s, costs, tr] = await Promise.all([productSales(db, id, from, to, tz), productCosts(db, today, [id]), getT()]);
  if (!s) notFound();
  const { product, lines, previous } = s;
  const unit = tr(product.unit);
  const amount = (n: number) => `${plainQty(n)} ${unit}`;
  const cartons = inCartons(s.qty, product);
  const { by, buckets } = salesOverTime(lines, from, to);
  const buyers = buyersOf(lines);
  const margin = profitOf([{ productId: id, qty: s.qty, cents: s.cents }], costs).marginPct;
  const change = (now: number, before: number) =>
    before > 0 ? <T vars={{ pct: `${now >= before ? "+" : ""}${Math.round(((now - before) / before) * 100)}%` }}>{"{pct} vs the period before"}</T> : <T>{"No sales in the period before"}</T>;
  const short = (d: string) => <Tx>{prettyDate(d, { day: "numeric", month: "short", year: "numeric" })}</Tx>;

  return (
    <>
      <div className="mb-3">
        <h2 className="text-lg font-semibold text-slate-900">{product.name}</h2>
        <p className="text-xs text-slate-500">
          {[product.sku, product.packSize].filter(Boolean).join(" · ")} · <T vars={{ qty: amount(product.stock) }}>{"{qty} in stock now"}</T>
        </p>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={<T>{"Quantity sold"}</T>} value={amount(s.qty)} icon={Boxes} tone="blue" hint={<>{cartons && <>{cartons} · </>}{change(s.qty, previous.qty)}</>} />
        <Stat label={<T>{"Sales value"}</T>} value={aud(s.cents)} icon={TrendingUp} tone="green" hint={change(s.cents, previous.cents)} />
        <Stat label={<T>{"Invoices"}</T>} value={s.invoices} icon={Receipt} hint={<T vars={{ n: s.customers }}>{s.customers === 1 ? "{n} customer" : "{n} customers"}</T>} />
        <Stat
          label={<T>{"Average price"}</T>}
          value={s.qty ? aud(Math.round(s.cents / s.qty)) : "—"}
          icon={Scale}
          tone="violet"
          hint={margin === null ? <T vars={{ unit }}>{"per {unit}"}</T> : <T vars={{ unit, pct: margin }}>{"per {unit} · {pct}% margin"}</T>}
        />
      </div>

      {(s.returnedQty > 0 || s.oldSystem.invoices > 0) && (
        <ul className="mb-4 space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
          {s.returnedQty > 0 && <li><T vars={{ qty: amount(s.returnedQty) }}>{"{qty} of these have been returned. Returns aren't taken off the figures above."}</T></li>}
          {s.oldSystem.invoices > 0 && (
            <li><T vars={{ qty: amount(s.oldSystem.qty), n: s.oldSystem.invoices }}>{"Another {qty} went out on {n} invoices from the old system (by the day they were taken off stock). They aren't in the figures above."}</T></li>
          )}
        </ul>
      )}

      {!lines.length ? (
        <Card>
          <EmptyState icon={PackageSearch} title={<T>{"None sold in this period"}</T>}>
            <T>{"Choose other dates to see when it was sold."}</T>
          </EmptyState>
        </Card>
      ) : (
        <>
          <Card className="mb-4">
            <CardHeader
              title={<T>{by === "day" ? "Sold per day" : by === "week" ? "Sold per week" : "Sold per month"}</T>}
              subtitle={<T vars={{ qty: amount((s.qty / days) * 7) }}>{"{qty} a week on average"}</T>}
            />
            <DailyChart series={buckets.map((b) => ({ day: b.from, to: b.to, value: Math.round(b.qty * 100) / 100, orders: b.invoices }))} today={today} by={by} unit={unit} />
          </Card>

          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title={<T>{"Who bought it"}</T>} subtitle={<T>{"Most first"}</T>} />
              <ul className="max-h-[32rem] divide-y divide-line overflow-auto border-t border-line text-sm">
                {buyers.map((b) => (
                  <li key={b.id} className="flex items-center gap-3 px-4 py-2">
                    <span className="min-w-0 flex-1">
                      <Link href={`/admin/customers/${b.id}`} className="block truncate font-medium hover:text-blue-700 hover:underline">
                        {b.name}
                      </Link>
                      <span className="block text-xs text-slate-500 tabular-nums">
                        <T vars={{ n: b.invoices }}>{b.invoices === 1 ? "{n} invoice" : "{n} invoices"}</T> · <T vars={{ date: tr(prettyDate(b.last, { day: "numeric", month: "short" })) }}>{"last {date}"}</T>
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block font-semibold">{amount(b.qty)}</span>
                      <span className="block text-xs text-slate-500">
                        {aud(b.cents)} · {Math.round((b.qty / s.qty) * 100)}%
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader
                title={<T>{"Invoices"}</T>}
                subtitle={lines.length > MAX_LINES ? <T vars={{ n: MAX_LINES, all: lines.length }}>{"The latest {n} of {all}; the CSV has them all"}</T> : <T>{"Newest first"}</T>}
              />
              <ul className="max-h-[32rem] divide-y divide-line overflow-auto border-t border-line text-sm">
                {lines.slice(0, MAX_LINES).map((l, i) => (
                  <li key={`${l.orderId}:${i}`} className="flex items-center gap-3 px-4 py-2">
                    <span className="min-w-0 flex-1">
                      <Link href={`/admin/sales/${l.orderId}/invoice`} className="font-medium text-blue-700 hover:underline">
                        {l.invoice}
                      </Link>
                      <span className="ml-2 text-xs text-slate-500">{short(l.day)}</span>
                      <span className="block truncate text-xs text-slate-500">{l.customer}</span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block font-semibold">{amount(l.qty)}</span>
                      <span className="block text-xs text-slate-500">{aud(l.cents)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
