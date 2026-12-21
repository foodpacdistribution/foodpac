"use client";

import { BadgeCheck, CalendarClock, ChevronLeft, ChevronRight, ClipboardList, Download, Plus, Search, ShoppingBag, Trash2, TriangleAlert, X } from "lucide-react";
import Link from "@/components/link";
import { useState, useTransition } from "react";
import { deleteSales, markManyPaid, markSalesDelivered, moveSalesDay, setFulfilment } from "@/app/actions/sales";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { Badge, btn, Card, cx, EmptyState, inputCls, PageHeader, Stat } from "@/components/ui";
import { isoWeekday, mondayOf, prettyDate, shiftDate, WEEKDAYS } from "@/lib/dates";
import type { FulfilmentStatus, InvoiceStatus, PaymentMethod, PaymentStatus, SalesStatus } from "@/lib/db/schema";
import { aud, PAYMENT_METHOD_LABEL, PAYMENT_STATUS, SALES_STATUS, SHIPPING, shipStage } from "@/lib/money";
import type { PortalStage } from "@/lib/portal";
import { Tx, useT } from "@/components/i18n";
import { PrintInvoicesLink } from "@/components/print-invoices";
import { pickListsHref } from "@/lib/invoice-print";
import { BatchInvoices, type BatchReport, BatchReportCard } from "./batch-invoices";
import { type ShipReport, ShipReportCard, ShipToDriver } from "./ship-sales";
import { MISSED_HIDDEN_COOKIE } from "./missed-banner";

/** Closes the banner for good on this browser, until the number of missed orders goes past `count`. */
function hideMissedBanner(count: number) {
  document.cookie = `${MISSED_HIDDEN_COOKIE}=${count}; path=/admin; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}

type Row = {
  id: string;
  number: string;
  customer: string;
  /** The customer's account is locked: it can't ship. */
  held: boolean;
  items: number;
  totalCents: number;
  deliveryDate: string;
  /** The customer collects it from the warehouse. */
  pickup: boolean;
  /** The day it was placed (business timezone). */
  orderedOn: string;
  status: SalesStatus;
  paymentStatus: PaymentStatus;
  /** Some of it has been received. */
  partPaid: boolean;
  dueCents: number;
  paymentMethod: PaymentMethod;
  fulfilment: FulfilmentStatus;
  delivery: PortalStage | null;
  dueDate: string | null;
  invoiceStatus: InvoiceStatus;
  /** The final invoice has been emailed to the customer. */
  emailed: boolean;
  /** Units on this order still waiting for stock. */
  waiting: number;
  /** Its delivery day has passed and it wasn't delivered. */
  missed: boolean;
};

export function SalesClient({
  rows,
  view,
  filters,
  today,
  todaySalesCents,
  page,
  pageSize,
  totals,
  emailEnabled,
  week,
  missedCount,
  missedHidden,
  backCount,
  draftCount,
  isAdmin,
  drivers,
  customerName,
}: {
  rows: Row[];
  view: string;
  /** `by`: "placed" when the dates are the day ordered, "" for the delivery day. */
  filters: { q: string; from: string; to: string; by: string; customer: string };
  /** The customer the list is narrowed to, if it is. */
  customerName: string | null;
  today: string;
  todaySalesCents: number;
  /** One week's delivery days (its Monday as `start`), with how many orders are on each. */
  week: { start: string; days: { date: string; orders: number }[] };
  page: number;
  pageSize: number;
  /** Over every order the list matches, not just this page. */
  totals: { orders: number; totalCents: number; toPick: number; unpaid: number };
  emailEnabled: boolean;
  missedCount: number;
  /** The banner was closed when this many orders had missed their day. */
  missedHidden: number;
  backCount: number;
  /** Orders saved part-way through, to finish later. */
  draftCount: number;
  isAdmin: boolean;
  /** Active drivers, to put ticked orders on their shipment. */
  drivers: { id: string; name: string }[];
}) {
  const tr = useT();
  // Ticked orders, kept with what the list showed for them, so ticks on other pages stay ticked and counted.
  const [selected, setSelected] = useState<Map<string, Row>>(new Map());
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [bannerClosedAt, setBannerClosedAt] = useState(missedHidden);
  const [datesOpen, setDatesOpen] = useState(!!(filters.from || filters.to));
  const [batch, setBatch] = useState<BatchReport | null>(null);
  const [shipped, setShipped] = useState<ShipReport | null>(null);
  // A new map each time, the old one left as it was: React may run this twice (and does in development).
  const toggle = (r: Row) =>
    setSelected((s) => {
      const next = new Map(s);
      if (!next.delete(r.id)) next.set(r.id, r);
      return next;
    });
  /** Ticks or unticks every order on this page, leaving other pages' ticks as they are. */
  const tickPage = (on: boolean) =>
    setSelected((s) => {
      const next = new Map(s);
      for (const r of rows) if (on) next.set(r.id, r);
      else next.delete(r.id);
      return next;
    });
  // What this page shows now is the latest for its orders; ones ticked on other pages keep what they showed.
  const picked = [...selected.values()].map((r) => rows.find((x) => x.id === r.id) ?? r);
  const ids = picked.map((r) => r.id);
  const toPick = picked.filter((r) => r.status === "confirmed").map((r) => r.id);
  const selectedCents = picked.reduce((t, r) => t + r.totalCents, 0);
  const offPage = picked.filter((r) => !rows.some((x) => x.id === r.id)).length;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const filtered = !!(filters.q || filters.from || filters.to || filters.customer);
  const placed = filters.by === "placed";
  const pages = Math.max(1, Math.ceil(totals.orders / pageSize));
  const query = (over: Record<string, string>) => {
    const p = new URLSearchParams({ view, ...filters, ...over });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return p.toString();
  };
  /** Only the orders delivered on that day, back to the first page. */
  const dayHref = (day: string) => `/admin/sales?${query({ from: day, to: day, page: "" })}`;
  const oneDay = filters.from && filters.from === filters.to ? filters.from : "";
  /** The delivery day picked in the week's buttons. */
  const pickedDay = placed ? "" : oneDay;
  /** Every order out on that day (open view, no other filter); the picked day again lets go of it. */
  const deliveryDayHref = (day: string) => (pickedDay === day ? `/admin/sales?view=open&week=${week.start}` : `/admin/sales?view=open&from=${day}&to=${day}`);
  /** Another week in the buttons; a single day picked is let go, as it's in the week shown. */
  const weekHref = (days: number) => `/admin/sales?${query({ week: shiftDate(week.start, days), ...(pickedDay ? { from: "", to: "" } : {}), page: "" })}`;
  const thisWeek = mondayOf(today);
  const weekLabel =
    week.start === thisWeek
      ? tr("This week")
      : week.start === shiftDate(thisWeek, 7)
        ? tr("Next week")
        : week.start === shiftDate(thisWeek, -7)
          ? tr("Last week")
          : tr("Week of {date}", { date: tr(prettyDate(week.start, { day: "numeric", month: "short" })) });

  // A different list (view, search, dates): what was ticked isn't in it any more. Another page of the same list keeps the ticks.
  const listKey = query({ page: "" });
  const [prevListKey, setPrevListKey] = useState(listKey);
  if (prevListKey !== listKey) {
    setPrevListKey(listKey);
    setSelected(new Map());
  }

  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>, clear = true) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Updated") : (r.error ?? "Something went wrong"), tone: r.ok ? "ok" : "warn" });
      if (r.ok && clear) setSelected(new Map());
    });

  /** Not shipped → shipped → delivered. */
  const shippingBadge = (r: Row) => {
    const st = shipStage(r.fulfilment, r.delivery);
    return <Badge tone={SHIPPING[st].tone}>{tr(SHIPPING[st].label)}</Badge>;
  };

  const missedBadge = (r: Row) => (r.missed ? <Badge tone="red">{tr("Missed day")}</Badge> : null);

  const paymentBadge = (r: Row) => {
    const overdue = r.paymentStatus === "unpaid" && r.dueDate && r.dueDate < today;
    return <Badge tone={overdue ? "red" : PAYMENT_STATUS[r.paymentStatus].tone}>{overdue ? tr("Overdue") : r.partPaid ? tr("Part paid") : tr(PAYMENT_STATUS[r.paymentStatus].label)}</Badge>;
  };

  return (
    <>
      <PageHeader
        title={tr("Sales")}
        subtitle={tr("Orders from the online shop and orders entered here by staff. Confirmed orders go to the route planner automatically on their delivery day.")}
        actions={
          <>
            {rows.length > 0 && (
              <a href={`/admin/sales/export?${query({})}`} download className={btn("secondary")}>
                <Download className="size-4" /> {tr("Export CSV")}
              </a>
            )}
            <Link href={ids.length ? `/admin/sales/picklist?ids=${ids.join(",")}` : "/admin/sales/picklist"} className={btn("secondary")}>
              <ClipboardList className="size-4" /> {ids.length ? tr(`Pick list (${ids.length})`) : tr("Pick list")}
            </Link>
            <Link href="/admin/sales/new" className={btn("primary")}>
              <Plus className="size-4" /> {tr("New order")}
            </Link>
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={tr("Sales today")} value={aud(todaySalesCents)} icon={ShoppingBag} tone="green" />
        <Stat label={tr("To pick")} value={totals.toPick} hint={tr("Confirmed, not started in the warehouse")} tone="amber" />
        <Stat label={tr("Awaiting payment")} value={totals.unpaid} hint={tr("In this view")} tone="violet" />
        {/* With orders ticked: what those come to. Otherwise the whole list (every page). */}
        {ids.length ? (
          <Stat label={tr("Total selected")} value={aud(selectedCents)} hint={tr(ids.length === 1 ? "{n} order" : "{n} orders", { n: ids.length })} tone="blue" />
        ) : (
          <Stat label={tr("Total in view")} value={aud(totals.totalCents)} hint={tr(totals.orders === 1 ? "{n} order" : "{n} orders", { n: totals.orders })} />
        )}
      </div>

      <form action="/admin/sales" className="mb-3 flex flex-wrap items-end gap-2">
        {/* A search from the open orders looks through every order, so older ones turn up too. */}
        <input type="hidden" name="view" value={view === "open" ? "all" : view} />
        {filters.customer && <input type="hidden" name="customer" value={filters.customer} />}
        <label className="relative min-w-0 flex-1 max-sm:min-w-[50%] sm:w-72 sm:flex-none">
          <span className="sr-only">{tr("Search")}</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input type="search" name="q" defaultValue={filters.q} placeholder={tr("Order number, customer or code")} className={cx(inputCls, "pl-9")} />
        </label>
        {/* Phones: the dates stay folded away until wanted, so the orders are in view sooner. */}
        <button type="button" onClick={() => setDatesOpen((o) => !o)} aria-expanded={datesOpen} aria-label={tr("Filter by date")} className={btn(datesOpen ? "primary" : "secondary", "md", "shrink-0 px-2.5 sm:hidden")}>
          <CalendarClock className="size-4" />
        </button>
        <button className={btn("secondary", "md", "shrink-0 sm:hidden")}>{tr("Search")}</button>
        <label className={cx("w-full text-xs text-slate-500 sm:w-auto", !datesOpen && "max-sm:hidden")}>
          {tr("Dates are")}
          <select name="by" defaultValue={filters.by} className={cx(inputCls, "mt-0.5 w-full sm:w-auto")}>
            <option value="">{tr("Delivery day")}</option>
            <option value="placed">{tr("Day ordered")}</option>
          </select>
        </label>
        <label className={cx("w-[calc(50%-4px)] text-xs text-slate-500 sm:w-auto", !datesOpen && "max-sm:hidden")}>
          {tr("From")}
          <input type="date" name="from" defaultValue={filters.from} className={cx(inputCls, "mt-0.5 w-full sm:w-auto")} />
        </label>
        <label className={cx("w-[calc(50%-4px)] text-xs text-slate-500 sm:w-auto", !datesOpen && "max-sm:hidden")}>
          {tr("to")}
          <input type="date" name="to" defaultValue={filters.to} className={cx(inputCls, "mt-0.5 w-full sm:w-auto")} />
        </label>
        <button className={btn("secondary", "md", "max-sm:hidden")}>{tr("Search")}</button>
        {/* Orders placed today (delivery days have their own buttons below). */}
        {placed && (
          <Link href={dayHref(today)} aria-current={oneDay === today ? "true" : undefined} className={btn(oneDay === today ? "primary" : "secondary", "md", cx("shrink-0", !datesOpen && "max-sm:hidden"))}>
            {tr("Today")}
          </Link>
        )}
        {filtered && (
          <Link href={`/admin/sales?view=${view}`} className={btn("ghost")}>
            <X className="size-4" /> {tr("Clear")}
          </Link>
        )}
      </form>

      {filters.customer && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 py-1 pr-1 pl-3 text-blue-900">
            {tr("Customer: {name}", { name: customerName ?? "?" })}
            <Link href={`/admin/sales?${query({ customer: "", page: "" })}`} aria-label={tr("Show every customer")} className="grid size-6 place-items-center rounded-full hover:bg-blue-100">
              <X className="size-3.5" />
            </Link>
          </span>
        </div>
      )}

      {/* The week's delivery days, each with its number of orders: tap one for only that day's orders. */}
      <nav aria-label={tr("Delivery days")} className="-mx-4 mb-3 flex items-center gap-1.5 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:px-0">
        <Link href={weekHref(-7)} aria-label={tr("Previous week")} className={btn("ghost", "icon", "shrink-0")}>
          <ChevronLeft className="size-4" />
        </Link>
        <span className="min-w-14 shrink-0 text-center text-xs font-medium whitespace-nowrap text-slate-500">{weekLabel}</span>
        <Link href={weekHref(7)} aria-label={tr("Next week")} className={btn("ghost", "icon", "shrink-0")}>
          <ChevronRight className="size-4" />
        </Link>
        {week.days.map(({ date, orders }) => {
          const on = pickedDay === date;
          const past = date < today;
          return (
            <Link
              key={date}
              href={deliveryDayHref(date)}
              aria-current={on ? "true" : undefined}
              className={cx(
                "flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm transition-colors",
                on ? "border-blue-600 bg-blue-600 text-white shadow-sm" : "border-line bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50",
                past && !on && "opacity-60",
              )}
            >
              <span className="font-semibold">{tr(WEEKDAYS[isoWeekday(date) - 1])}</span>
              <span className={cx("text-xs", on ? "text-blue-100" : date === today ? "font-semibold text-blue-700" : "text-slate-500")}>
                {date === today ? tr("Today") : tr(prettyDate(date, { day: "numeric", month: "short" }))}
              </span>
              <span
                className={cx(
                  "min-w-6 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums",
                  on ? "bg-white/20 text-white" : orders ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-400",
                )}
              >
                {orders}
              </span>
            </Link>
          );
        })}
      </nav>

      {missedCount > Math.max(bannerClosedAt, missedHidden) && view !== "missed" && (
        <div className="mb-3 flex items-center rounded-xl border border-red-200 bg-red-50 text-sm text-red-900">
          <Link href="/admin/sales?view=missed" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-l-xl py-2.5 pl-3.5 hover:bg-red-100/70">
            <TriangleAlert className="size-4 shrink-0 text-red-600" />
            <span className="min-w-0 flex-1">
              <b>{tr(missedCount === 1 ? "1 order missed its delivery day" : "{n} orders missed their delivery day", { n: missedCount })}</b>{" "}
              <span className="text-red-800/80">{tr("Not delivered yet. Move them to another day or cancel them.")}</span>
            </span>
            <span className="shrink-0 pr-2 font-semibold">{tr("Sort out")} →</span>
          </Link>
          {/* Closed by hand: back only when more orders miss their day (the tab keeps the count meanwhile). */}
          <button
            type="button"
            onClick={() => {
              hideMissedBanner(missedCount);
              setBannerClosedAt(missedCount);
            }}
            aria-label={tr("Close")}
            title={tr("Hide until more orders miss their day")}
            className="mr-1.5 grid size-8 shrink-0 place-items-center rounded-lg text-red-700 hover:bg-red-100"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      <div className="-mx-4 mb-3 flex items-center gap-1.5 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:flex-wrap sm:gap-2 sm:overflow-visible sm:px-0">
        {[
          ["open", "Open"],
          ["missed", missedCount ? `Missed day (${missedCount})` : "Missed day"],
          ["back", backCount ? `Back orders (${backCount})` : "Back orders"],
          ["email", "To email"],
          ["unpaid", "Unpaid"],
          ["overdue", "Overdue"],
          ["all", "All"],
          ["cancelled", "Cancelled"],
        ].map(([v, label]) => {
          return (
            <Link key={v} href={`/admin/sales?${query({ view: v, page: "" })}`} className={btn(view === v ? "primary" : "ghost", "sm", "shrink-0")}>
              {<Tx>{label}</Tx>}
            </Link>
          );
        })}
        {/* Drafts aren't orders yet, so they have a page of their own. */}
        {draftCount > 0 && (
          <Link href="/admin/sales/drafts" className={btn("ghost", "sm", "shrink-0 text-violet-700 hover:bg-violet-50")}>
            {tr("Drafts ({n})", { n: draftCount })}
          </Link>
        )}
      </div>

      {ids.length > 0 && (
        <div className="sticky top-28 z-20 mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-1 text-xs font-semibold text-blue-900">
            {tr("{n} selected", { n: ids.length })}
            {offPage > 0 && <span className="font-normal text-blue-800/80"> · {tr("{n} on other pages", { n: offPage })}</span>}
          </span>
          <PrintInvoicesLink by="ids" ids={ids} />
          {/* Only confirmed orders are picked. A plain link: hovering it shouldn't make the PDF. */}
          {toPick.length > 0 && (
            <a href={pickListsHref(toPick)} download className={btn("secondary", "sm")}>
              <Download className="size-3.5" /> {tr("Download pick lists ({n})", { n: toPick.length })}
            </a>
          )}
          <BatchInvoices rows={picked} emailEnabled={emailEnabled} onDone={() => setSelected(new Map())} onResult={setBatch} />
          <ShipToDriver
            ids={toPick}
            drivers={drivers}
            onDone={(r) => {
              setShipped(r);
              if (r.ok) setSelected(new Map());
            }}
          />
          <button disabled={pending} onClick={() => run(() => setFulfilment(ids, "loaded"))} className={btn("secondary", "sm")}>
            {tr("Mark shipped")}
          </button>
          <button
            disabled={pending}
            onClick={() => confirm(tr("Mark the ticked orders delivered? They're recorded as delivered by the office, without a signature, and the customers aren't emailed.")) && run(() => markSalesDelivered(ids))}
            className={btn("secondary", "sm")}
          >
            {tr("Mark delivered")}
          </button>
          <button disabled={pending} onClick={() => run(() => moveSalesDay(ids, "next"))} className={btn("secondary", "sm")}>
            <CalendarClock className="size-3.5" /> {tr("Next delivery day")}
          </button>
          <span className="flex items-center gap-1">
            <span className="w-36 shrink-0">
              <input type="date" aria-label={tr("Move to day")} min={today} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className={cx(inputCls, "h-8 py-0 text-xs")} />
            </span>
            <button disabled={pending || !moveTo} onClick={() => run(() => moveSalesDay(ids, moveTo))} className={btn("secondary", "sm")}>
              {tr("Move")}
            </button>
          </span>
          <button disabled={pending} onClick={() => confirm(tr("Mark the ticked orders paid in full? A bank transfer for what is due on each is recorded with today's date.")) && run(() => markManyPaid(ids))} className={btn("secondary", "sm")}>
            <BadgeCheck className="size-3.5" /> {tr("Mark paid")}
          </button>
          {isAdmin && (
            <button
              disabled={pending}
              className={btn("danger", "sm")}
              onClick={() => {
                if (!confirm(tr("Permanently delete {n} orders?\n\nTheir items, delivery and proof of delivery are removed and undelivered stock goes back on the shelf. Use it for test orders only. Card payments are not refunded by this.", { n: ids.length }))) return;
                run(() => deleteSales(ids));
              }}
            >
              <Trash2 className="size-3.5" /> {" "}{tr("Delete")}</button>
          )}
          <button className={cx(btn("ghost", "sm"), "ml-auto")} onClick={() => setSelected(new Map())}>
            {tr("Clear")}
          </button>
        </div>
      )}

      {batch && <BatchReportCard report={batch} onClose={() => setBatch(null)} />}
      {shipped && <ShipReportCard report={shipped} onClose={() => setShipped(null)} />}

      {rows.length === 0 ? (
        <Card>
          <EmptyState icon={ShoppingBag} title={tr("No orders here")}>
            {filtered ? tr("Try another search or date range.") : view === "missed" ? tr("Every order whose day has passed was delivered.") : view === "back" ? tr("No back orders. Goods still waiting for stock can be split off an order into one.") : tr("Orders placed in the online shop appear here.")}</EmptyState>
        </Card>
      ) : (
        <>
          {/* Phones: one card per order. */}
          <div className="space-y-2 md:hidden">
            <label className="flex items-center gap-2 px-1 text-xs text-slate-500">
              <input type="checkbox" checked={allSelected} onChange={(e) => tickPage(e.target.checked)} />
              {tr("Select all")} ({rows.length})
            </label>
            {rows.map((r) => (
              <Card key={r.id} className={cx("p-3", r.status === "cancelled" && "opacity-60", selected.has(r.id) && "ring-2 ring-blue-400")}>
                <div className="flex gap-3">
                  <input type="checkbox" aria-label={`Select ${r.number}`} checked={selected.has(r.id)} onChange={() => toggle(r)} className="mt-1" />
                  <Link href={`/admin/sales/${r.id}`} className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold text-blue-700">{r.number}</span>
                      <span className="font-semibold tabular-nums">{aud(r.totalCents)}</span>
                    </span>
                    <span className="block truncate text-sm text-slate-700">{r.customer}</span>
                    <span className="block text-xs text-slate-500">
                      <Tx>{prettyDate(r.deliveryDate, { weekday: "short", day: "numeric", month: "short" })}</Tx> · {tr(r.items === 1 ? "{n} item" : "{n} items", { n: r.items })}
                    </span>
                    <span className="block text-[11px] text-slate-400">{tr("Ordered {when}", { when: tr(prettyDate(r.orderedOn, { day: "numeric", month: "short", ...(r.orderedOn.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }) })) })}</span>
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {r.pickup && <Badge tone="amber">{tr("Pickup")}</Badge>}
                      <Badge tone={SALES_STATUS[r.status].tone}>{<Tx>{SALES_STATUS[r.status].label}</Tx>}</Badge>
                      {paymentBadge(r)}
                      {r.status === "confirmed" && shippingBadge(r)}
                      {missedBadge(r)}
                      {r.held && r.status !== "cancelled" && r.delivery !== "delivered" && <Badge tone="red">{tr("Account locked")}</Badge>}
                      {r.waiting > 0 && r.status !== "cancelled" && <Badge tone="red">{tr("{n} waiting for stock", { n: r.waiting })}</Badge>}
                      {r.status === "back_order" && r.waiting === 0 && <Badge tone="green">{tr("Goods in: check with the customer")}</Badge>}
                    </span>
                  </Link>
                </div>
              </Card>
            ))}
          </div>

          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="w-10 px-3 py-2.5">
                    <input type="checkbox" aria-label={tr("Select all")} checked={allSelected} onChange={(e) => tickPage(e.target.checked)} />
                  </th>
                  <th className="px-2 py-2.5 font-medium">{tr("Order")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Delivery day")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Status")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Payment")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Shipping")}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{tr("Total")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={cx("border-b border-line last:border-0 hover:bg-slate-50/60", r.status === "cancelled" && "opacity-60", selected.has(r.id) && "bg-blue-50/50")}>
                    <td className="px-3 py-2.5">
                      <input type="checkbox" aria-label={`Select ${r.number}`} checked={selected.has(r.id)} onChange={() => toggle(r)} />
                    </td>
                    <td className="px-2 py-2.5">
                      <Link href={`/admin/sales/${r.id}`} className="font-semibold text-blue-700 hover:underline">
                        {r.number}
                      </Link>
                      <p className="text-xs text-slate-500">
                        {r.customer} · {tr(r.items === 1 ? "{n} item" : "{n} items", { n: r.items })}
                      </p>
                      {r.pickup && <Badge tone="amber" className="mt-1 mr-1">{tr("Pickup")}</Badge>}
                      {r.held && r.status !== "cancelled" && r.delivery !== "delivered" && <Badge tone="red" className="mt-1 mr-1">{tr("Account locked")}</Badge>}
                      {r.waiting > 0 && r.status !== "cancelled" && <Badge tone="red" className="mt-1">{tr("{n} waiting for stock", { n: r.waiting })}</Badge>}
                      {r.status === "back_order" && r.waiting === 0 && <Badge tone="green" className="mt-1">{tr("Goods in: check with the customer")}</Badge>}
                    </td>
                    <td className={cx("px-2 py-2.5", r.deliveryDate === today && "font-semibold", r.missed && "text-red-700")}>
                      {/* Click the day to see only that day's orders. */}
                      <Link href={dayHref(r.deliveryDate)} title={tr("Only this day's orders")} className="hover:text-blue-700 hover:underline">
                        <Tx>{prettyDate(r.deliveryDate, { weekday: "short", day: "numeric", month: "short" })}</Tx>
                      </Link>
                      <p className="text-[11px] font-normal text-slate-400">{tr("Ordered {when}", { when: tr(prettyDate(r.orderedOn, { day: "numeric", month: "short", ...(r.orderedOn.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }) })) })}</p>
                      {r.missed && <p className="mt-0.5">{missedBadge(r)}</p>}
                    </td>
                    <td className="px-2 py-2.5">
                      <Badge tone={SALES_STATUS[r.status].tone}>{<Tx>{SALES_STATUS[r.status].label}</Tx>}</Badge>
                    </td>
                    <td className="px-2 py-2.5">
                      {paymentBadge(r)}
                      <p className="mt-0.5 text-[11px] text-slate-400">{tr(PAYMENT_METHOD_LABEL[r.paymentMethod])}</p>
                    </td>
                    <td className="px-2 py-2.5">
                      {r.status === "confirmed" ? shippingBadge(r) : "—"}
                      {r.status === "confirmed" && r.emailed && <p className="mt-0.5 text-[11px] text-slate-400">{tr("Invoice emailed")}</p>}
                    </td>
                    <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                      {aud(r.totalCents)}
                      {r.partPaid && <span className="block text-[11px] font-normal text-slate-500">{tr("{amount} to pay", { amount: aud(r.dueCents) })}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {pages > 1 && (
            <nav aria-label={tr("Pages")} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
              <span className="tabular-nums">
                {tr("{from}–{to} of {n} orders", { from: (page - 1) * pageSize + 1, to: (page - 1) * pageSize + rows.length, n: totals.orders })}
              </span>
              <span className="flex items-center gap-1.5">
                {page > 1 && (
                  <Link href={`/admin/sales?${query({ page: String(page - 1) })}`} className={btn("secondary", "sm")}>
                    {tr("Previous page")}
                  </Link>
                )}
                <span className="px-1 tabular-nums">{tr("Page {page} of {pages}", { page, pages })}</span>
                {page < pages && (
                  <Link href={`/admin/sales?${query({ page: String(page + 1) })}`} className={btn("secondary", "sm")}>
                    {tr("Next page")}
                  </Link>
                )}
              </span>
            </nav>
          )}
        </>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}
