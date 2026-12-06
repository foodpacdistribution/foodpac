import { eq } from "drizzle-orm";
import { FileText, Printer, Search, X } from "lucide-react";
import type { Metadata } from "next";
import { T } from "@/components/i18n";
import Link from "@/components/link";
import { btn, Card, cx, EmptyState, inputCls, PageHeader, Stat } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers } from "@/lib/db/schema";
import { dateFormat, getT } from "@/lib/i18n/server";
import { INVOICE_PAGE, invoiceFilters, invoiceTotals, listInvoices, MAX_DOWNLOAD } from "@/lib/invoice-list";
import { MAX_PRINT, printInvoicesHref } from "@/lib/invoice-print";
import { aud, PAYMENT_STATUS } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { BatchDownload, InvoicePick, type InvoiceRow, InvoiceTable } from "./invoice-table";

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
  // Changing the search starts a new selection; turning pages keeps it.
  const pickKey = query({});
  // Printing takes the ids: the matching invoices on this page, or (one customer) the first ones that fit.
  const printIds = rows.map((r) => r.id).slice(0, MAX_PRINT);
  const filtered = !!(f.q || f.from || f.to || f.status !== "all");

  return (
    <InvoicePick key={pickKey} max={MAX_DOWNLOAD}>
      <PageHeader
        title={who ? <T vars={{ name: who.name }}>{"Invoices · {name}"}</T> : <T>{"Invoices"}</T>}
        subtitle={<T>{"Every tax invoice, newest first. Tick the ones you want, on any page, then download them together or print them."}</T>}
        actions={
          totals.count > 0 && (
            <>
              <a href={printInvoicesHref("ids", printIds)} target="_blank" className={btn("secondary")}>
                <Printer className="size-4" /> <T vars={{ n: printIds.length }}>{"Print this page ({n})"}</T>
              </a>
              {/* Downloads the ticked invoices. */}
              <BatchDownload />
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
        <InvoiceTable
          rows={rows.map((r): InvoiceRow => {
            const overdue = r.paymentStatus === "unpaid" && !!r.dueDate && r.dueDate < today;
            return {
              id: r.id,
              number: r.number,
              emailed: r.emailed,
              customer: r.customer,
              customerHref: who ? null : `/admin/invoices?${query({ customer: r.customerId, q: undefined })}`,
              issued: r.invoicedAt ? day.format(r.invoicedAt) : "—",
              due: r.dueDate ? day.format(new Date(`${r.dueDate}T12:00:00Z`)) : "—",
              overdue,
              payment: PAYMENT_STATUS[r.paymentStatus],
              totalCents: r.totalCents,
              toPayCents: r.paymentStatus === "unpaid" && r.dueCents !== r.totalCents ? r.dueCents : null,
            };
          })}
        />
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
    </InvoicePick>
  );
}
