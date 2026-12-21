"use client";

import { AlertTriangle, PackagePlus, FileImage, MapPinCheck, Package, Pencil, Pin, Plus, Search, Send, ShieldAlert, ShieldCheck, Trash2, Upload, Zap } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { addDemoOrders, confirmOrderLocation, deleteOrders, geocodeOrders, rescheduleOrders, saveOrder } from "@/app/actions/orders";
import { cancelSale, deleteSales } from "@/app/actions/sales";
import { DeliveryMap } from "@/components/map";
import { FormError, Modal, SubmitButton, KeptForm, useKeptForm } from "@/components/client-ui";
import { DateNav } from "@/components/date-nav";
import { shiftDate } from "@/lib/dates";
import { Badge, btn, Card, ColorDot, cx, EmptyState, Field, GEOCODE_STATUS, inputCls, ORDER_STATUS, PageHeader, Spinner } from "@/components/ui";
import { DELIVERY_PLACE_WARN_M, describeDeliveryPlace, mapPinUrl } from "@/lib/orders";
import type { orders as ordersTable } from "@/lib/db/schema";
import { formatClock, formatMinutesClock, minutesToInput } from "@/lib/time";
import { Tx, useLocale, useT } from "@/components/i18n";
import { intlLocale } from "@/lib/i18n";
import { PrintInvoicesLink } from "@/components/print-invoices";

type Order = Omit<typeof ordersTable.$inferSelect, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
  /** Position on the driver's planned route for this day (1 = first delivery), and the planned arrival. */
  stopSeq?: number | null;
  stopEtaS?: number | null;
  /** Made from a sales order, so it has an invoice to print (imported and hand-added ones don't). */
  hasInvoice: boolean;
  /** The live sales order this delivery is for: removing the delivery means cancelling or deleting that. */
  sale: { id: string; number: string } | null;
};
type Driver = { id: string; name: string; color: string };
type Depot = { id: string; name: string };

export function OrdersClient(props: {
  /** Admins can also delete delivered orders (test data). */
  isAdmin: boolean;
  date: string;
  today: string;
  status: string;
  q: string;
  demoMode: boolean;
  defaultServiceMin: number;
  counts: Record<string, number>;
  orders: Order[];
  drivers: Driver[];
  depots: Depot[];
}) {
  const tr = useT();
  const { date, orders, drivers } = props;
  const [record, setRecord] = useState<Order | null>(null);
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Order | "new" | null>(null);
  // An order whose map pin is being checked (approximate or not-found address).
  const [locating, setLocating] = useState<Order | null>(null);
  // An order whose delete button was pressed (asks how first).
  const [removing, setRemoving] = useState<Order | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [geo, setGeo] = useState<{ done: number; total: number } | null>(null);
  const [rescheduleTo, setRescheduleTo] = useState(shiftDate(date, 1));
  const [pending, startTransition] = useTransition();

  // Clear the selection whenever the visible list changes.
  const listKey = `${date}|${props.status}|${props.q}`;
  const [prevListKey, setPrevListKey] = useState(listKey);
  if (prevListKey !== listKey) {
    setPrevListKey(listKey);
    setSelected(new Set());
  }

  const needGeocode = orders.filter((o) => o.geocodeStatus === "pending" || o.geocodeStatus === "failed");
  // Orders for this day that drivers can't see yet (not planned, or planned but not dispatched).
  const notSent = props.counts.pending + props.counts.planned;
  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const allSelected = orders.length > 0 && orders.every((o) => selected.has(o.id));

  function report(r: { ok: boolean; message?: string; error?: string }) {
    setNotice(r.ok ? { tone: "ok", text: r.message ?? "Done" } : { tone: "error", text: r.error ?? "Failed" });
  }

  async function runGeocode(ids: string[]) {
    setGeo({ done: 0, total: ids.length });
    let failed = 0;
    let approx = 0;
    for (let i = 0; i < ids.length; i += 5) {
      const r = await geocodeOrders(ids.slice(i, i + 5));
      if (!r.ok) {
        report(r);
        break;
      }
      failed += (r.data ?? []).filter((x) => x && x.status === "failed").length;
      approx += (r.data ?? []).filter((x) => x && x.status === "approximate").length;
      setGeo({ done: Math.min(ids.length, i + 5), total: ids.length });
    }
    setGeo(null);
    // Say what is still left to do: a re-check can only match an address, a person confirms the pin.
    setNotice(
      failed || approx
        ? {
            tone: "error",
            text: [
              failed ? tr("{n} address(es) could not be found.", { n: failed }) : "",
              approx ? tr("{n} could only be placed approximately.", { n: approx }) : "",
              tr('Click "Approximate" or "Not found" on each to check its pin on the map and confirm it.'),
            ]
              .filter(Boolean)
              .join(" "),
          }
        : { tone: "ok", text: "All addresses verified." },
    );
    router.refresh();
  }

  const tabs = [
    ["", "All", props.counts.all],
    ["attention", "Needs attention", props.counts.attention],
    ["pending", "Unplanned", props.counts.pending],
    ["planned", "Planned", props.counts.planned],
    ["dispatched", "Dispatched", props.counts.dispatched],
    ["delivered", "Delivered", props.counts.delivered],
    ["failed", "Failed", props.counts.failed],
  ] as const;

  const qs = (over: Record<string, string>) => {
    const p = new URLSearchParams({ date, ...(props.status ? { status: props.status } : {}), ...(props.q ? { q: props.q } : {}), ...over });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/admin/orders?${p}`;
  };

  return (
    <>
      <PageHeader
        title={tr("Orders")}
        subtitle={tr("Everything that needs delivering on the selected day.")}
        actions={
          <>
            <DateNav date={date} today={props.today} basePath="/admin/orders" />
            <Link href={`/admin/orders/import?date=${date}`} className={btn("secondary")}>
              <Upload className="size-4" /> {" "}{tr("Import")}</Link>
            <button className={btn("primary")} onClick={() => setEditing("new")}>
              <Plus className="size-4" /> {" "}{tr("Add order")}</button>
          </>
        }
      />

      {notice && (
        <div
          key={notice.text}
          className={cx(
            "mb-4 flex animate-rise items-center justify-between rounded-lg px-3 py-2 text-sm ring-1",
            notice.tone === "ok" ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-red-50 text-red-700 ring-red-200",
          )}
        >
          {<Tx>{notice.text}</Tx>}
          <button className="text-xs opacity-70 hover:opacity-100" onClick={() => setNotice(null)}>
            {tr("Dismiss")}</button>
        </div>
      )}

      {needGeocode.length > 0 && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-amber-200 bg-amber-50/60 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm text-amber-900">
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              <strong>{needGeocode.length}</strong>{" "}
              {tr(needGeocode.length === 1 ? "address not yet located. Orders without a verified location can't be routed." : "addresses not yet located. Orders without a verified location can't be routed.")}
            </span>
          </div>
          <button className={btn("primary", "sm")} disabled={!!geo} onClick={() => runGeocode(needGeocode.map((o) => o.id))}>
            {geo ? <Spinner /> : <MapPinCheck className="size-4" />}
            {geo ? `Checking ${geo.done}/${geo.total}…` : tr("Verify addresses")}
          </button>
        </Card>
      )}

      {notSent > 0 && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-blue-200 bg-blue-50/60 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm text-blue-950">
            <Send className="size-4 shrink-0 text-blue-600" />
            <span>
              <strong>{notSent}</strong>{" "}
              {tr(notSent === 1 ? "order isn't on a driver's phone yet. Drivers receive orders once they're on a shipment (or the day's plan) that has been sent to them" : "orders aren't on a driver's phone yet. Drivers receive orders once they're on a shipment (or the day's plan) that has been sent to them")}{props.depots.length === 0 ? tr(", which needs a depot (where routes start)") : ""}.
            </span>
          </div>
          {props.depots.length === 0 ? (
            <Link href="/admin/settings" className={btn("primary", "sm")}>
              {tr("Add a depot")}</Link>
          ) : (
            <div className="flex gap-2">
              <Link href={`/admin/planner?date=${date}`} className={btn("secondary", "sm")}>
                {tr("Route Planner")}</Link>
              <Link href={`/admin/shipments?date=${date}`} className={btn("primary", "sm")}>
                <Send className="size-4" /> {" "}{tr("Create shipments")}</Link>
            </div>
          )}
        </Card>
      )}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-3 py-2.5">
          <div className="flex gap-1 overflow-x-auto">
            {tabs.map(([key, label, n]) => (
              <Link
                key={key}
                href={qs({ status: key })}
                className={cx(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap",
                  props.status === key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                {<Tx>{label}</Tx>}
                <span className={cx("tabular-nums", props.status === key ? "text-slate-300" : "text-slate-400")}>{n}</span>
              </Link>
            ))}
          </div>
          <form action="/admin/orders" className="relative w-full sm:w-64">
            <input type="hidden" name="date" value={date} />
            {props.status && <input type="hidden" name="status" value={props.status} />}
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
            <input name="q" defaultValue={props.q} placeholder={tr("Search order, customer, address")} className={cx(inputCls, "pl-8")} />
          </form>
        </div>

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-blue-50/60 px-3 py-2 text-sm">
            <span className="font-medium text-blue-900">{selected.size} {" "}{tr("selected")}</span>
            <PrintInvoicesLink by="deliveries" ids={orders.filter((o) => selected.has(o.id) && o.hasInvoice).map((o) => o.id)} />
            <button
              className={btn("secondary", "sm")}
              disabled={!!geo}
              onClick={() => runGeocode([...selected])}
            >
              <MapPinCheck className="size-3.5" /> {" "}{tr("Re-check address")}</button>
            <span className="flex items-center gap-1">
              <input type="date" value={rescheduleTo} onChange={(e) => setRescheduleTo(e.target.value)} className={cx(inputCls, "h-8 w-36 text-xs")} />
              <button
                className={btn("secondary", "sm")}
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    report(await rescheduleOrders([...selected], rescheduleTo));
                    setSelected(new Set());
                  })
                }
              >
                {tr("Move to date")}</button>
            </span>
            <button
              className={btn("danger", "sm")}
              disabled={pending}
              onClick={() => {
                const done = orders.filter((o) => selected.has(o.id) && (o.status === "delivered" || o.status === "failed")).length;
                const includeCompleted = done > 0 && props.isAdmin;
                const message = !done
                  ? `Delete ${selected.size} order(s)? This also removes them from any plan or shipment.`
                  : props.isAdmin
                    ? `Delete ${selected.size} order(s), including ${done} already delivered or failed?\n\nThis permanently removes their delivery records, photos and signatures. Use it for test data only.`
                    : `${done} of these are already delivered or failed and will be kept (only an admin can delete them). Delete the other ${selected.size - done}?`;
                if (!confirm(message)) return;
                startTransition(async () => {
                  report(await deleteOrders([...selected], { includeCompleted }));
                  setSelected(new Set());
                });
              }}
            >
              <Trash2 className="size-3.5" /> {" "}{tr("Delete")}</button>
          </div>
        )}

        {orders.length === 0 ? (
          <EmptyState icon={Package} title={props.counts.all ? "No orders match this filter" : "No orders for this day yet"}>
            {!props.counts.all && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Link href={`/admin/orders/import?date=${date}`} className={btn("primary", "sm")}>
                  <Upload className="size-3.5" /> {" "}{tr("Import a spreadsheet")}</Link>
                <button className={btn("secondary", "sm")} onClick={() => setEditing("new")}>
                  <Plus className="size-3.5" /> {" "}{tr("Add manually")}</button>
                {props.demoMode && (
                  <button
                    className={btn("ghost", "sm")}
                    disabled={pending}
                    onClick={() => startTransition(async () => report(await addDemoOrders(date)))}
                  >
                    <PackagePlus className="size-3.5" /> {" "}{tr("Load demo orders")}</button>
                )}
              </div>
            )}
          </EmptyState>
        ) : (
          <>
          {/* Phones: one card per delivery instead of a wide table. */}
          <ul className="divide-y divide-line md:hidden">
            {orders.map((o) => {
              const driver = o.driverId ? driverById.get(o.driverId) : null;
              const geoS = GEOCODE_STATUS[o.geocodeStatus];
              const toggle = () => {
                const next = new Set(selected);
                if (next.has(o.id)) next.delete(o.id);
                else next.add(o.id);
                setSelected(next);
              };
              return (
                <li key={o.id} className={cx("flex gap-3 px-4 py-3", selected.has(o.id) && "bg-blue-50/40")}>
                  <input type="checkbox" className="mt-1 size-4 shrink-0" checked={selected.has(o.id)} onChange={toggle} aria-label={`Select ${o.orderNumber}`} />
                  <button type="button" onClick={() => (o.status === "delivered" || o.status === "failed" ? setRecord(o) : setEditing(o))} className="min-w-0 flex-1 text-left">
                    <span className="flex items-start justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium break-all text-slate-900">
                        {o.stopSeq != null && <StopNo seq={o.stopSeq} color={driver?.color} />}
                        {o.orderNumber}
                        {o.priority > 0 && <Zap className="size-3.5 shrink-0 fill-amber-400 text-amber-500" />}
                      </span>
                      <Badge tone={ORDER_STATUS[o.status].tone} className="shrink-0">
                        {<Tx>{ORDER_STATUS[o.status].label}</Tx>}
                      </Badge>
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-slate-700">{o.customerName || "—"}</span>
                    <span className="block truncate text-sm text-slate-500">
                      {[o.address, o.suburb, o.postcode].filter((x, i) => i === 0 || (x && !o.address.includes(x))).join(", ")}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                      <span>
                        {o.windowStartMin === null && o.windowEndMin === null
                          ? tr("Any time")
                          : `${o.windowStartMin !== null ? formatMinutesClock(o.windowStartMin) : "…"} – ${o.windowEndMin !== null ? formatMinutesClock(o.windowEndMin) : "…"}`}
                      </span>
                      <span>
                        {tr("Qty")} {o.demand}
                      </span>
                      {driver && (
                        <span className="flex items-center gap-1">
                          <ColorDot color={driver.color} /> {driver.name}
                        </span>
                      )}
                      {o.stopEtaS != null && (
                        <span>
                          {tr("ETA")} {formatClock(o.stopEtaS)}
                        </span>
                      )}
                    </span>
                  </button>
                  {o.geocodeStatus !== "ok" && (
                    <button type="button" onClick={() => setLocating(o)} className="self-start" aria-label={tr("Check the pin on the map")}>
                      <Badge tone={geoS.tone}>
                        {<Tx>{geoS.label}</Tx>} <MapPinCheck className="size-3" />
                      </Badge>
                    </button>
                  )}
                  <button type="button" className={cx(btn("ghost", "icon"), "-mr-2 self-start text-slate-400 hover:text-red-600")} onClick={() => setRemoving(o)} aria-label={tr("Delete {n}", { n: o.orderNumber })}>
                    <Trash2 className="size-4" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[1040px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="w-10 px-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(orders.map((o) => o.id)))}
                      aria-label={tr("Select all")}
                    />
                  </th>
                  <th className="px-3 py-2.5">{tr("Stop order")}</th>
                  <th className="px-3 py-2.5">{tr("Order")}</th>
                  <th className="px-3 py-2.5">{tr("Customer")}</th>
                  <th className="px-3 py-2.5">{tr("Delivery address")}</th>
                  <th className="px-3 py-2.5">{tr("Window")}</th>
                  <th className="px-3 py-2.5 text-right">{tr("Unload")}</th>
                  <th className="px-3 py-2.5 text-right">{tr("Qty")}</th>
                  <th className="px-3 py-2.5">{tr("Driver")}</th>
                  <th className="px-3 py-2.5">{tr("Status")}</th>
                  <th className="w-10 px-3 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {orders.map((o) => {
                  const driver = o.driverId ? driverById.get(o.driverId) : null;
                  const pinned = o.pinnedDriverId ? driverById.get(o.pinnedDriverId) : null;
                  const geoS = GEOCODE_STATUS[o.geocodeStatus];
                  return (
                    <tr key={o.id} className={cx("hover:bg-slate-50/70", selected.has(o.id) && "bg-blue-50/40")}>
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={selected.has(o.id)}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(o.id)) next.delete(o.id);
                            else next.add(o.id);
                            setSelected(next);
                          }}
                          aria-label={`Select ${o.orderNumber}`}
                        />
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {o.stopSeq != null ? (
                          <span className="flex items-center gap-2">
                            <StopNo seq={o.stopSeq} color={driver?.color} />
                            <span className="text-xs tabular-nums text-slate-500" title={tr("ETA")}>
                              {formatClock(o.stopEtaS)}
                            </span>
                          </span>
                        ) : o.pickup ? (
                          // Collected from the warehouse: never on a route.
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800" title={tr("The customer collects this from the warehouse. It isn't put on a van.")}>
                            {tr("Pickup")}
                          </span>
                        ) : (
                          <span className="text-slate-400" title={tr("Not on a route yet")}>—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          {o.orderNumber}
                          {o.priority > 0 && (
                            <span title={tr("High priority")}>
                              <Zap className="size-3.5 fill-amber-400 text-amber-500" />
                            </span>
                          )}
                        </div>
                        {o.source !== "manual" && o.source !== "import" && (
                          <span className="text-[10px] uppercase tracking-wide text-slate-400">{o.source === "quick_route" ? tr("Quick route") : o.source.startsWith("feed:") ? o.source.slice(5) : o.source === "shop" ? tr("Shop") : o.source}</span>
                        )}
                      </td>
                      <td className="max-w-44 truncate px-3 py-2.5 text-slate-700">{o.customerName || "—"}</td>
                      <td className="px-3 py-2.5">
                        <div className="max-w-72 truncate text-slate-800" title={o.geocodeLabel ?? undefined}>
                          {[o.address, o.suburb, o.postcode].filter((x, i) => i === 0 || (x && !o.address.includes(x))).join(", ")}
                        </div>
                        {o.geocodeStatus !== "ok" && (
                          <button type="button" onClick={() => setLocating(o)} title={tr("Check the pin on the map")} className="mt-1 flex items-center gap-1">
                            <Badge tone={geoS.tone}>
                              {<Tx>{geoS.label}</Tx>} <MapPinCheck className="size-3" />
                            </Badge>
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-slate-700">
                        {o.windowStartMin === null && o.windowEndMin === null ? (
                          <span className="text-slate-400">{tr("Any time")}</span>
                        ) : (
                          `${o.windowStartMin !== null ? formatMinutesClock(o.windowStartMin) : "…"} – ${o.windowEndMin !== null ? formatMinutesClock(o.windowEndMin) : "…"}`
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                        {o.serviceMin ?? <span className="text-slate-400">{props.defaultServiceMin}</span>}m
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{o.demand}</td>
                      <td className="px-3 py-2.5">
                        {driver ? (
                          <span className="flex items-center gap-1.5 whitespace-nowrap text-slate-700">
                            <ColorDot color={driver.color} />
                            {driver.name}
                          </span>
                        ) : pinned ? (
                          <span className="flex items-center gap-1 whitespace-nowrap text-xs text-slate-500" title={tr("Pinned driver")}>
                            <Pin className="size-3" />
                            {pinned.name}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {o.status === "delivered" || o.status === "failed" ? (
                          <button onClick={() => setRecord(o)} title={tr("View delivery record")} className="flex items-center gap-1">
                            <Badge tone={ORDER_STATUS[o.status].tone}>
                              {<Tx>{ORDER_STATUS[o.status].label}</Tx>} <FileImage className="size-3" />
                            </Badge>
                          </button>
                        ) : (
                          <Badge tone={ORDER_STATUS[o.status].tone}>{<Tx>{ORDER_STATUS[o.status].label}</Tx>}</Badge>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="flex items-center">
                          <button className={btn("ghost", "icon")} onClick={() => setEditing(o)} aria-label={`Edit ${o.orderNumber}`}>
                            <Pencil className="size-3.5" />
                          </button>
                          <button className={cx(btn("ghost", "icon"), "text-slate-400 hover:text-red-600")} onClick={() => setRemoving(o)} aria-label={tr("Delete {n}", { n: o.orderNumber })} title={tr("Delete")}>
                            <Trash2 className="size-3.5" />
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </Card>

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? "Add order" : "Edit order"} wide>
        {editing !== null && (
          <OrderForm
            key={editing === "new" ? "new" : editing.id}
            order={editing === "new" ? null : editing}
            date={date}
            drivers={drivers}
            depots={props.depots}
            defaultServiceMin={props.defaultServiceMin}
            onDone={(msg) => {
              setEditing(null);
              setNotice({ tone: "ok", text: msg });
            }}
          />
        )}
      </Modal>

      <Modal open={locating !== null} onClose={() => setLocating(null)} title={locating ? `${tr("Check location")} · ${locating.orderNumber}` : ""} wide>
        {locating && (
          <LocationCheck
            key={locating.id}
            order={locating}
            near={orders.find((o) => o.lat !== null && o.lng !== null) ?? null}
            onCancel={() => setLocating(null)}
            onDone={(msg) => {
              setLocating(null);
              setNotice({ tone: "ok", text: msg });
              router.refresh();
            }}
          />
        )}
      </Modal>
      <Modal open={removing !== null} onClose={() => setRemoving(null)} title={removing ? tr("Delete {n}", { n: removing.orderNumber }) : ""}>
        {removing && (
          <RemoveOrder
            order={removing}
            isAdmin={props.isAdmin}
            onDone={(r) => {
              setRemoving(null);
              report(r);
              setSelected(new Set());
              router.refresh();
            }}
          />
        )}
      </Modal>

      <Modal open={record !== null} onClose={() => setRecord(null)} title={record ? `${tr("Delivery record")} · ${record.orderNumber}` : ""}>
        {record && <DeliveryRecord key={record.id} orderId={record.id} />}
      </Modal>
    </>
  );
}

type RecordEvent = {
  id: string;
  type: string;
  at: string;
  driverName: string | null;
  recipient: string | null;
  reason: string | null;
  note: string | null;
  place: { lat: number; lng: number; accuracyM: number | null; distanceM: number | null } | null;
  proofs: { id: string; kind: "photo" | "signature"; at: string; sha256: string | null; intact: boolean | null }[];
};

function DeliveryRecord({ orderId }: { orderId: string }) {
  const tr = useT();
  const locale = intlLocale(useLocale());
  const [events, setEvents] = useState<RecordEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/orders/${orderId}/record`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { events: RecordEvent[] }) => setEvents(d.events))
      .catch(() => setError("Couldn't load the delivery record."));
  }, [orderId]);
  if (error) return <FormError message={error} />;
  if (!events) return <p className="py-6 text-center text-sm text-slate-400">{tr("Loading…")}</p>;
  if (!events.length) return <p className="py-6 text-center text-sm text-slate-500">{tr("No driver activity recorded for this order.")}</p>;
  return (
    <ol className="space-y-4">
      {events.map((e) => (
        <li key={e.id} className="rounded-lg border border-line p-3">
          <div className="flex items-center justify-between gap-2">
            <Badge tone={e.type === "delivered" ? "green" : e.type === "failed" ? "red" : "blue"}>
              {e.type === "delivered" ? tr("Delivered") : e.type === "failed" ? tr("Delivery failed") : tr("Route started")}
            </Badge>
            <span className="text-xs text-slate-500">
              {new Date(e.at).toLocaleString(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
              {e.driverName && ` · ${e.driverName}`}
            </span>
          </div>
          <dl className="mt-2 space-y-0.5 text-sm">
            {e.recipient && (
              <p>
                <span className="text-slate-500">{tr("Received by:")}</span> {e.recipient}
              </p>
            )}
            {e.reason && (
              <p>
                <span className="text-slate-500">{tr("Reason:")}</span> {<Tx>{e.reason}</Tx>}
              </p>
            )}
            {e.note && (
              <p>
                <span className="text-slate-500">{tr("Note:")}</span> {e.note}
              </p>
            )}
            {e.place && (
              <p className={cx((e.place.distanceM ?? 0) > DELIVERY_PLACE_WARN_M && "text-amber-700")}>
                <span className="text-slate-500">{tr("Confirmed at:")}</span>{" "}
                <a href={mapPinUrl(e.place.lat, e.place.lng)} target="_blank" rel="noreferrer" className="underline">
                  {describeDeliveryPlace(e.place.distanceM, e.place.accuracyM) ?? tr("view on map")}
                </a>
              </p>
            )}
          </dl>
          {e.proofs.length > 0 && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              {e.proofs.map((p) => (
                <a key={p.id} href={`/api/proofs/${p.id}`} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-line bg-slate-50">
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated private image */}
                  <img src={`/api/proofs/${p.id}`} alt={p.kind === "photo" ? "Delivery photo" : "Customer signature"} className={cx("w-full", p.kind === "photo" ? "h-40 object-cover" : "h-28 object-contain bg-white")} />
                  <span className="block px-2 py-1 text-[11px] text-slate-500">
                    {p.kind === "photo" ? tr("Photo") : tr("Signature")}
                    {/* Sent by the driver after the delivery was confirmed. */}
                    {new Date(p.at).getTime() - new Date(e.at).getTime() > 5 * 60_000 && (
                      <span className="ml-1 text-amber-700">
                        · {tr("added later")} {new Date(p.at).toLocaleString(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                      </span>
                    )}
                  </span>
                  {p.sha256 && (
                    <span
                      title={`SHA-256 ${p.sha256}`}
                      className={cx("flex items-center gap-1 border-t border-line px-2 py-1 font-mono text-[10px]", p.intact ? "text-emerald-700" : "text-red-600")}
                    >
                      {p.intact ? <ShieldCheck className="size-3 shrink-0" /> : <ShieldAlert className="size-3 shrink-0" />}
                      {p.intact ? tr("Unchanged since upload") : tr("Changed after upload")} · {p.sha256.slice(0, 10)}…
                    </span>
                  )}
                </a>
              ))}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function OrderForm({
  order,
  date,
  drivers,
  depots,
  defaultServiceMin,
  onDone,
}: {
  order: Order | null;
  date: string;
  drivers: Driver[];
  depots: Depot[];
  defaultServiceMin: number;
  onDone: (msg: string) => void;
}) {
  const tr = useT();
  const [state, form] = useKeptForm(saveOrder);
  useEffect(() => {
    if (state?.ok) onDone(state.message ?? "Saved");
  }, [state, onDone]);

  return (
    <KeptForm form={form} className="space-y-4">
      {order && <input type="hidden" name="id" value={order.id} />}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={tr("Order number")} hint={order ? undefined : "Leave blank to generate"}>
          <input name="orderNumber" defaultValue={order?.orderNumber} className={inputCls} />
        </Field>
        <Field label={tr("Delivery date")}>
          <input name="deliveryDate" type="date" required defaultValue={order?.deliveryDate ?? date} className={inputCls} />
        </Field>
        <Field label={tr("Priority")}>
          <select name="priority" defaultValue={String(order?.priority ?? 0)} className={inputCls}>
            <option value="0">{tr("Normal")}</option>
            <option value="1">{tr("High — serve early")}</option>
          </select>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Customer")}>
          <input name="customerName" defaultValue={order?.customerName} className={inputCls} />
        </Field>
        <Field label={tr("Phone")}>
          <input name="phone" type="tel" defaultValue={order?.phone ?? ""} className={inputCls} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_10rem_7rem]">
        <Field label={tr("Street address *")}>
          <input name="address" required defaultValue={order?.address} placeholder={tr("12 Example St")} className={inputCls} />
        </Field>
        <Field label={tr("Suburb")}>
          <input name="suburb" defaultValue={order?.suburb ?? ""} className={inputCls} />
        </Field>
        <Field label={tr("Postcode")}>
          <input name="postcode" defaultValue={order?.postcode ?? ""} className={inputCls} />
        </Field>
      </div>
      {order?.geocodeLabel && (
        <p className="-mt-2 text-xs text-slate-500">
          {tr("Located as:")}{" "}<span className="text-slate-700">{order.geocodeLabel}</span>
        </p>
      )}
      {!!order?.goods?.length && (
        <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-line">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <Package className="size-3.5" /> {tr("Goods (from the invoice)")} · {order.goods.length}
          </p>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-slate-700">
            {order.goods.map((g, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-10 shrink-0 text-right font-medium tabular-nums">{g.qty !== null ? `${g.qty}×` : "•"}</span>
                <span className="min-w-0">
                  {g.name}
                  {g.unit && <span className="text-slate-400"> · {g.unit}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label={tr("Window from")}>
          <input name="windowStart" type="time" defaultValue={minutesToInput(order?.windowStartMin)} className={inputCls} />
        </Field>
        <Field label={tr("Window until")}>
          <input name="windowEnd" type="time" defaultValue={minutesToInput(order?.windowEndMin)} className={inputCls} />
        </Field>
        <Field label={tr("Unload (min)")}>
          <input name="serviceMin" type="number" min={0} placeholder={String(defaultServiceMin)} defaultValue={order?.serviceMin ?? ""} className={inputCls} />
        </Field>
        <Field label={tr("Quantity (units)")}>
          <input name="demand" type="number" min={0} defaultValue={order?.demand ?? 1} className={inputCls} />
        </Field>
      </div>
      <Field label={tr("Always deliver with")} hint={tr("The planner gives this order to this driver. It reaches their phone once the day's route is planned and dispatched.")}>
        <select name="pinnedDriverId" defaultValue={order?.pinnedDriverId ?? ""} className={inputCls}>
          <option value="">{tr("Any driver")}</option>
          {drivers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </Field>
      {depots.length > 1 && (
        <Field label={tr("Ship from depot")} hint={tr("Only drivers based at this depot will be given the order.")}>
          <select name="depotId" defaultValue={order?.depotId ?? ""} className={inputCls}>
            <option value="">{tr("Any depot")}</option>
            {depots.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={tr("Delivery notes")}>
        <textarea name="notes" rows={2} defaultValue={order?.notes ?? ""} className={cx(inputCls, "h-auto py-2")} />
      </Field>
      <FormError message={state && !state.ok ? state.error : null} />
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <SubmitButton pendingText={tr("Saving & locating…")}>{order ? tr("Save changes") : tr("Add order")}</SubmitButton>
      </div>
    </KeptForm>
  );
}

/**
 * Shows an order's pin close up so staff can check it: confirm it as it is, or drag it onto the
 * right building first. Addresses that weren't found start next to another order of the day.
 */
function LocationCheck({ order, near, onCancel, onDone }: { order: Order; near: Order | null; onCancel: () => void; onDone: (msg: string) => void }) {
  const tr = useT();
  const start =
    order.lat !== null && order.lng !== null
      ? { lat: order.lat, lng: order.lng }
      : near?.lat != null && near.lng != null
        ? { lat: near.lat, lng: near.lng }
        : { lat: -27.4698, lng: 153.0251 };
  const [pos, setPos] = useState(start);
  const [moved, setMoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const located = order.lat !== null && order.lng !== null;
  const address = [order.address, order.suburb, order.postcode].filter((x, i) => i === 0 || (x && !order.address.includes(x))).join(", ");

  return (
    <div className="space-y-3">
      <div className="text-sm">
        <p className="font-medium text-slate-900">{order.customerName || order.orderNumber}</p>
        <p className="text-slate-600">{address}</p>
        {order.geocodeLabel && (
          <p className="mt-1 text-xs text-slate-500">
            {tr("Located as:")} <span className="text-slate-700">{order.geocodeLabel}</span>
          </p>
        )}
      </div>
      <div className="h-80 overflow-hidden rounded-xl border border-line">
        <DeliveryMap
          singleZoom={located ? 18 : 13}
          routes={[]}
          stops={[{ id: order.id, routeId: null, lat: pos.lat, lng: pos.lng, label: "", color: "#2563eb", status: "pending", next: true, title: order.customerName || order.orderNumber, lines: [address] }]}
          onMoveStop={(_id, lat, lng) => {
            setPos({ lat, lng });
            setMoved(true);
          }}
        />
      </div>
      <p className="text-xs text-slate-500">
        {moved
          ? tr("Pin moved. Save it as this order's delivery location.")
          : located
            ? tr("If the pin isn't on the right building, drag it there (Satellite helps). Otherwise confirm it.")
            : tr("This address wasn't found. Drag the pin to the delivery address, then save.")}
      </p>
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className={btn("secondary")} onClick={onCancel}>
          {tr("Cancel")}
        </button>
        <button
          type="button"
          className={btn("primary")}
          disabled={pending || (!located && !moved)}
          onClick={() =>
            startTransition(async () => {
              const r = await confirmOrderLocation(order.id, pos.lat, pos.lng);
              if (r.ok) onDone(r.message ?? "Location confirmed");
              else setError(r.error ?? "Failed");
            })
          }
        >
          {pending ? <Spinner className="size-4" /> : <MapPinCheck className="size-4" />} {moved || !located ? tr("Save this location") : tr("Location is right")}
        </button>
      </div>
    </div>
  );
}

/** The order's place on its driver's route, in the driver's colour. */
function StopNo({ seq, color }: { seq: number; color?: string }) {
  return (
    <span
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums text-white"
      style={{ backgroundColor: color ?? "#64748b" }}
    >
      {seq}
    </span>
  );
}

/**
 * How one delivery is removed. A shop order's delivery goes with its sales order: cancelled (kept on
 * record, stock back, card refunded) while it hasn't gone out, or deleted for good by an admin (an
 * order entered by mistake). A delivery typed in or imported is simply deleted.
 */
function RemoveOrder({ order: o, isAdmin, onDone }: { order: Order; isAdmin: boolean; onDone: (r: { ok: boolean; message?: string; error?: string }) => void }) {
  const tr = useT();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) onDone(r);
      else setError(r.error ?? "Failed");
    });
  const completed = o.status === "delivered" || o.status === "failed";
  const gone = completed || o.status === "dispatched";
  const who = [o.orderNumber, o.customerName].filter(Boolean).join(" · ");

  if (!o.sale) {
    const blocked = completed && !isAdmin;
    return (
      <div className="space-y-4 text-sm">
        <p className="font-medium text-slate-900">{who}</p>
        <p className="text-slate-600">
          {blocked
            ? tr("This delivery is already done and keeps its photo and signature. Only an admin can delete it.")
            : completed
              ? tr("This delivery is already done. Deleting it also removes its photo and signature for good.")
              : tr("The delivery is deleted and taken off any plan or driver's run.")}
        </p>
        {error && <FormError message={error} />}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={btn("danger")}
            disabled={pending || blocked}
            onClick={() => run(() => deleteOrders([o.id], { includeCompleted: completed && isAdmin }))}
          >
            {pending ? <Spinner /> : <Trash2 className="size-4" />} {tr("Delete")}
          </button>
        </div>
      </div>
    );
  }

  const sale = o.sale;
  return (
    <div className="space-y-4 text-sm">
      <p className="font-medium text-slate-900">{who}</p>
      <p className="text-slate-600">{tr("This delivery is for a shop order, so it goes with the order.")}</p>
      <div className="space-y-2">
        <div className="rounded-lg border border-line p-3">
          <div className="flex items-center justify-between gap-3">
            <span>
              <span className="block font-medium text-slate-900">{tr("Cancel the order")}</span>
              <span className="block text-xs text-slate-500">
                {gone ? tr("Not possible: it's already out for delivery or delivered.") : tr("Kept on record as cancelled. Stock goes back and card payments are refunded.")}
              </span>
            </span>
            <button type="button" className={btn("secondary", "sm")} disabled={pending || gone} onClick={() => confirm(tr("Cancel {n}?", { n: sale.number })) && run(() => cancelSale(sale.id))}>
              {tr("Cancel order")}
            </button>
          </div>
        </div>
        {isAdmin && (
          <div className="rounded-lg border border-red-200 bg-red-50/40 p-3">
            <div className="flex items-center justify-between gap-3">
              <span>
                <span className="block font-medium text-red-800">{tr("Delete for good")}</span>
                <span className="block text-xs text-slate-600">
                  {tr("For an order entered by mistake: the order, its invoice and its delivery are removed. Stock goes back unless it was delivered.")}
                </span>
              </span>
              <button
                type="button"
                className={btn("danger", "sm")}
                disabled={pending}
                onClick={() => confirm(tr("Delete {n} for good? This can't be undone.", { n: sale.number })) && run(() => deleteSales([sale.id]))}
              >
                {pending ? <Spinner /> : <Trash2 className="size-3.5" />} {tr("Delete")}
              </button>
            </div>
          </div>
        )}
      </div>
      {error && <FormError message={error} />}
      <p className="text-xs text-slate-500">
        <Link href={`/admin/sales/${sale.id}`} className="font-medium text-blue-700 hover:underline">
          {tr("Open the sales order")} →
        </Link>
      </p>
    </div>
  );
}
