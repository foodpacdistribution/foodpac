import { eq } from "drizzle-orm";
import { Download, FileText, Printer, Search, X } from "lucide-react";
import type { Metadata } from "next";
import { T } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, cx, EmptyState, inputCls, PageHeader, Stat } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers } from "@/lib/db/schema";
import { dateFormat, getT } from "@/lib/i18n/server";
import { INVOICE_PAGE, invoiceFilters, invoiceTotals, listInvoices, MAX_DOWNLOAD } from "@/lib/invoice-list";
import { MAX_PRINT, printInvoicesHref } from "@/lib/invoice-print";
import { aud, PAYMENT_STATUS } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";

export const metadata: Metadata = { title: "Invoices" };

/**
 * Every tax invoice, newest first: all customers, or one customer's (?customer=), to look through,
 * open, and download as PDFs (one at a time, or all that match as a zip) or print in one go.
 */
export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const f = invoiceFilters(sp);
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const db = await getDb();
  const s = await getSettings(db);
  const [rows, totals, [who]] = await Promise.all([
    listInvoices(db, f, s.timezone, page),
    invoiceTotals(db, f, s.timezone),
    f.customer ? db.select({ id: customers.id, name: customers.name, code: customers.code }).from(customers).where(eq(customers.id, f.customer)).limit(1) : Promise.resolve([]),
  ]);
  const day = await dateFormat({ timeZone: s.timezone, dateStyle: "medium" });
  const tr = await getT();
  const today = todayIn(s.timezone);
  const pages = Math.max(1, Math.ceil(totals.count / INVOICE_PAGE));
  const query = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const all = { customer: f.customer, q: f.q, from: f.from, to: f.to, status: f.status === "all" ? undefined : f.status, page: undefined, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return p.toString();
  };
  const downloadHref = `/admin/invoices/download?${query({})}`;
  // Printing takes the ids: the matching invoices on this page, or (one customer) the first ones that fit.
  const printIds = rows.map((r) => r.id).slice(0, MAX_PRINT);
  const filtered = !!(f.q || f.from || f.to || f.status !== "all");

  return (
    <>
      <PageHeader
        title={who ? <T vars={{ name: who.name }}>{"Invoices · {name}"}</T> : <T>{"Invoices"}</T>}
        subtitle={<T>{"Every tax invoice, newest first. Pick a customer to see all of theirs, then download them as PDFs or print them."}</T>}
        actions={
          totals.count > 0 && (
            <>
              <a href={printInvoicesHref("ids", printIds)} target="_blank" className={btn("secondary")}>
                <Printer className="size-4" /> <T vars={{ n: printIds.length }}>{"Print this page ({n})"}</T>
              </a>
              {/* A plain link: hovering it shouldn't make the PDFs. */}
              <a href={downloadHref} download className={btn("primary")}>
                <Download className="size-4" />{" "}
                {totals.count === 1 ? <T>{"Download PDF"}</T> : <T vars={{ n: Math.min(totals.count, MAX_DOWNLOAD) }}>{"Download all ({n} PDFs)"}</T>}
              </a>
            </>
          )
        }
      />

      {who && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <Link href={`/admin/customers/${who.id}`} className="font-medium text-blue-700 hover:underline">
            {who.name} <span className="font-mono text-xs text-slate-500">{who.code}</span>
          </Link>
          <Link href={`/admin/invoices?${query({ customer: undefined })}`} className={btn("ghost", "sm")}>
            <X className="size-3.5" /> <T>{"All customers"}</T>
          </Link>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label={tr("Invoices")} value={totals.count} icon={FileText} />
        <Stat label={tr("Total")} value={aud(totals.totalCents)} tone="blue" />
        <Stat label={tr("Still owing")} value={aud(totals.owingCents)} tone="amber" />
      </div>

      <form action="/admin/invoices" className="mb-3 flex flex-wrap items-end gap-2">
        {f.customer && <input type="hidden" name="customer" value={f.customer} />}
        <label className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
          <span className="sr-only">
            <T>{"Search"}</T>
          </span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input type="search" name="q" defaultValue={f.q} placeholder={tr("Customer, code or invoice number")} className={cx(inputCls, "pl-9")} />
        </label>
        <label className="text-xs text-slate-500">
          <T>{"Issued from"}</T>
          <input type="date" name="from" defaultValue={f.from} className={cx(inputCls, "mt-0.5")} />
        </label>
        <label className="text-xs text-slate-500">
          <T>{"to"}</T>
          <input type="date" name="to" defaultValue={f.to} className={cx(inputCls, "mt-0.5")} />
        </label>
        <label className="text-xs text-slate-500">
          <T>{"Payment"}</T>
          <select name="status" defaultValue={f.status} className={cx(inputCls, "mt-0.5")}>
            <option value="all">{tr("All")}</option>
            <option value="unpaid">{tr("Unpaid")}</option>
            <option value="paid">{tr("Paid")}</option>
          </select>
        </label>
        <button className={btn("secondary")}>
          <T>{"Search"}</T>
        </button>
        {filtered && (
          <Link href={`/admin/invoices?${query({ q: undefined, from: undefined, to: undefined, status: undefined })}`} className={btn("ghost")}>
            <X className="size-4" /> <T>{"Clear"}</T>
          </Link>
        )}
      </form>

      {rows.length === 0 ? (
        <Card>
          <EmptyState icon={FileText} title={<T>{"No invoices here"}</T>}>
            <T>{"An order's tax invoice is issued when the order is confirmed."}</T>
          </EmptyState>
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">
                  <T>{"Invoice"}</T>
                </th>
                <th className="px-2 py-2.5 font-medium">
                  <T>{"Customer"}</T>
                </th>
                <th className="px-2 py-2.5 font-medium">
                  <T>{"Issued"}</T>
                </th>
                <th className="px-2 py-2.5 font-medium">
                  <T>{"Due"}</T>
                </th>
                <th className="px-2 py-2.5 font-medium">
                  <T>{"Payment"}</T>
                </th>
                <th className="px-2 py-2.5 text-right font-medium">
                  <T>{"Total"}</T>
                </th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const overdue = r.paymentStatus === "unpaid" && !!r.dueDate && r.dueDate < today;
                return (
                  <tr key={r.id} className="border-b border-line last:border-0 hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <Link href={`/admin/sales/${r.id}/invoice`} className="font-semibold text-blue-700 hover:underline">
                        {r.number}
                      </Link>
                      {r.emailed && (
                        <span className="ml-1.5 text-[11px] text-slate-400">
                          <T>{"Emailed"}</T>
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5">
                      {who ? (
                        r.customer
                      ) : (
                        <Link href={`/admin/invoices?${query({ customer: r.customerId, q: undefined })}`} title={tr("All of this customer's invoices")} className="hover:text-blue-700 hover:underline">
                          {r.customer}
                        </Link>
                      )}
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-slate-600">{r.invoicedAt ? day.format(r.invoicedAt) : "—"}</td>
                    <td className={cx("px-2 py-2.5 whitespace-nowrap", overdue ? "font-medium text-red-700" : "text-slate-600")}>{r.dueDate ? day.format(new Date(`${r.dueDate}T12:00:00Z`)) : "—"}</td>
                    <td className="px-2 py-2.5">
                      {overdue ? (
                        <Badge tone="red">
                          <T>{"Overdue"}</T>
                        </Badge>
                      ) : (
                        <Badge tone={PAYMENT_STATUS[r.paymentStatus].tone}>
                          <T>{PAYMENT_STATUS[r.paymentStatus].label}</T>
                        </Badge>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right font-medium whitespace-nowrap tabular-nums">
                      {aud(r.totalCents)}
                      {r.paymentStatus === "unpaid" && r.dueCents !== r.totalCents && (
                        <span className="block text-[11px] font-normal text-slate-500">
                          <T vars={{ amount: aud(r.dueCents) }}>{"{amount} to pay"}</T>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <Link href={`/admin/sales/${r.id}/invoice`} className={btn("ghost", "sm")}>
                        <FileText className="size-3.5" /> <T>{"View"}</T>
                      </Link>
                      <a href={`/admin/invoices/download?id=${r.id}`} download className={btn("ghost", "sm")}>
                        <Download className="size-3.5" /> PDF
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      {pages > 1 && (
        <nav aria-label={tr("Pages")} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
          <span className="tabular-nums">
            <T vars={{ from: (page - 1) * INVOICE_PAGE + 1, to: (page - 1) * INVOICE_PAGE + rows.length, n: totals.count }}>{"{from}–{to} of {n} invoices"}</T>
          </span>
          <span className="flex items-center gap-1.5">
            {page > 1 && (
              <Link href={`/admin/invoices?${query({ page: String(page - 1) })}`} className={btn("secondary", "sm")}>
                <T>{"Previous page"}</T>
              </Link>
            )}
            <span className="px-1 tabular-nums">
              <T vars={{ page, pages }}>{"Page {page} of {pages}"}</T>
            </span>
            {page < pages && (
              <Link href={`/admin/invoices?${query({ page: String(page + 1) })}`} className={btn("secondary", "sm")}>
                <T>{"Next page"}</T>
              </Link>
            )}
          </span>
        </nav>
      )}
      {totals.count > MAX_DOWNLOAD && (
        <p className="mt-2 text-xs text-slate-500">
          <T vars={{ n: MAX_DOWNLOAD }}>{"Download all takes the newest {n}. Narrow the dates to get the rest."}</T>
        </p>
      )}
    </>
  );
}
