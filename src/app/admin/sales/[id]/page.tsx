import { asc, eq } from "drizzle-orm";
import { ArrowLeft, ClipboardList, Lock, PackageOpen, Pencil, Truck, Undo2, Warehouse } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { LinkPending } from "@/components/client-ui";
import { notFound } from "next/navigation";
import { Badge, btn, Card, CardHeader, ORDER_STATUS } from "@/components/ui";
import { PIPELINE, requireUser } from "@/lib/auth/dal";
import { prettyDate, WEEKDAYS } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { emailEnabled } from "@/lib/email";
import { customerEmail } from "@/lib/notify";
import { customerReturns, customers, orderRefunds, orders, quotes, salesOrderItems, salesOrders, users } from "@/lib/db/schema";
import { creditBalance } from "@/lib/credit";
import { CUSTOMER_RETURN_STATUS } from "@/lib/customer-return-labels";
import { amountDue, aud, awaitingCard, DELIVERY_STATE, isPartPaid, SHIPPING, shipStage, PAYMENT_METHOD_LABEL, PAYMENT_STATUS, PAYMENT_TERMS_LABEL, SALES_STATUS } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { mayServeId } from "@/lib/rep-scope";
import { editBlocker } from "@/lib/staff-orders";
import { formatMinutesClock, todayIn } from "@/lib/time";
import { isTestPayment } from "@/lib/stripe";
import { RefundRow } from "./refund-row";
import { InvoiceActions } from "./invoice-actions";
import { invoiceNo } from "@/lib/doc-numbers";
import { invoiceDay } from "@/lib/invoices";
import { shippingOf } from "@/lib/delivery-state";
import { Payments } from "./payments";
import { paidOnline, paymentsFor } from "@/lib/sale-payments";
import { ApplyCredit, MoveDay, SaleActions, SendBackOrder, SplitInvoice, SplitWaiting } from "./sale-actions";
import { splitBlocker } from "@/lib/back-orders";
import { T, Tx } from "@/components/i18n";
import { asSold } from "@/lib/stock-units";
import { dateFormat } from "@/lib/i18n/server";
import { orderHistory } from "@/lib/order-history";
import { OrderHistory } from "./history";

export const metadata: Metadata = { title: "Sales Order" };

export default async function SalePage({ params }: { params: Promise<{ id: string }> }) {
  // Sales staff see their own customers' orders, to check what they took; changing them is the office's.
  const me = await requireUser(PIPELINE);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await getDb();
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so || !(await mayServeId(db, me, so.customerId))) notFound();
  const office = me.role !== "sales";
  const [[c], items, s, [d], [by], emailTo, credit, returns, [fromQuote], payments, refunds, backOrders, [parent]] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, so.customerId)).limit(1),
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)),
    getSettings(db),
    so.deliveryOrderId ? db.select().from(orders).where(eq(orders.id, so.deliveryOrderId)).limit(1) : Promise.resolve([]),
    so.userId ? db.select({ name: users.name, role: users.role }).from(users).where(eq(users.id, so.userId)).limit(1) : Promise.resolve([]),
    customerEmail(db, so.customerId),
    creditBalance(db, so.customerId),
    db.select().from(customerReturns).where(eq(customerReturns.salesOrderId, so.id)),
    db.select({ id: quotes.id, number: quotes.number }).from(quotes).where(eq(quotes.salesOrderId, so.id)).limit(1),
    paymentsFor(db, so.id),
    db.select().from(orderRefunds).where(eq(orderRefunds.salesOrderId, so.id)),
    // Goods split off this order to wait for stock, and the order this one was split off.
    db.select({ id: salesOrders.id, number: salesOrders.number, status: salesOrders.status }).from(salesOrders).where(eq(salesOrders.backOrderOf, so.id)).orderBy(asc(salesOrders.number)),
    so.backOrderOf ? db.select({ id: salesOrders.id, number: salesOrders.number }).from(salesOrders).where(eq(salesOrders.id, so.backOrderOf)).limit(1) : Promise.resolve([]),
  ]);
  const history = await orderHistory(db, so);
  const dueCents = amountDue(so);
  const canEdit = !editBlocker(so);
  const ship = shipStage(so.fulfilment, d?.status ?? null);
  const waiting = items.reduce((n, it) => n + it.backorderQty, 0);
  // Orders entered in the back office say who took them.
  const enteredBy = by && by.role !== "customer" ? by.name : null;
  const fmt = await dateFormat({ timeZone: s.timezone, dateStyle: "medium", timeStyle: "short" });
  const today = todayIn(s.timezone);
  // Same rule as the "Missed day" list: confirmed, its day has passed, not delivered.
  const missed = so.status === "confirmed" && so.deliveryDate < today && d?.status !== "delivered";
  // The day can still change: confirmed, not delivered, not on a van that's out (missed orders have their own bar above).
  const canMove = office && so.status === "confirmed" && !missed && d?.status !== "delivered" && !(d?.status === "dispatched" && d.deliveryDate >= today);
  const canCancel = so.status !== "cancelled" && (!d || d.status === "pending" || d.status === "planned" || d.status === "failed");
  // Goods waiting for stock on a confirmed order can come off onto a back order.
  const canSplit = office && so.status === "confirmed" && !splitBlocker(so, items);
  const backOrder = so.status === "back_order";
  const allWaiting = items.every((it) => it.backorderQty === it.qty);
  // Goods can be split off by hand until it's delivered, as long as something stays on it.
  const canSplitByHand = office && so.status === "confirmed" && d?.status !== "delivered" && items.reduce((n, it) => n + it.qty, 0) > 1;
  // How much of its tax invoice's goods have reached the customer (back orders split off it included).
  const delivery = so.invoiceStatus === "final" && so.status === "confirmed" ? DELIVERY_STATE[(await shippingOf(db, so)).state] : null;

  return (
    <>
      {office ? (
        <Link href="/admin/sales" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft className="size-4" /> {" "}<T>{"Sales"}</T></Link>
      ) : (
        <Link href={`/admin/customers/${c.id}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft className="size-4" /> {c.name}
        </Link>
      )}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900"><T>{"Order"}</T>{" "}{so.number}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {c.name} <span className="font-mono text-xs">{c.code}</span> {" "}<T>{"· placed"}</T>{" "}{fmt.format(so.createdAt)}
            {enteredBy && (
              <>
                {" "}
                <T vars={{ name: enteredBy }}>{"· entered by {name}"}</T>
              </>
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge tone={SALES_STATUS[so.status].tone}>{<Tx>{SALES_STATUS[so.status].label}</Tx>}</Badge>
            <Badge tone={PAYMENT_STATUS[so.paymentStatus].tone}>{<Tx>{isPartPaid(so) ? "Part paid" : PAYMENT_STATUS[so.paymentStatus].label}</Tx>}</Badge>
            {so.status === "confirmed" && <Badge tone={SHIPPING[ship].tone}><Tx>{SHIPPING[ship].label}</Tx></Badge>}
            {delivery && <Badge tone={delivery.tone}><Tx>{delivery.label}</Tx></Badge>}
            {so.customerChangedAt && (
              <Badge tone="amber"><T vars={{ when: fmt.format(so.customerChangedAt) }}>{"Changed by the customer {when}"}</T></Badge>
            )}
            {fromQuote && (
              <Link href={`/admin/quotes/${fromQuote.id}`}>
                <Badge tone="blue">
                  <T vars={{ number: fromQuote.number }}>{"From quote {number}"}</T>
                </Badge>
              </Link>
            )}
            {so.status !== "cancelled" && waiting > 0 && <Badge tone="red"><T vars={{ n: waiting }}>{"{n} waiting for stock"}</T></Badge>}
            {parent && (
              <Link href={`/admin/sales/${parent.id}`}>
                <Badge tone="slate"><T vars={{ number: parent.number }}>{"Back order of {number}"}</T></Badge>
              </Link>
            )}
            {backOrders.map((b) => (
              <Link key={b.id} href={`/admin/sales/${b.id}`}>
                <Badge tone={SALES_STATUS[b.status].tone}><T vars={{ number: b.number }}>{"Back order {number}"}</T> · <Tx>{SALES_STATUS[b.status].label}</Tx></Badge>
              </Link>
            ))}
          </div>
        </div>
        {office && <div className="flex flex-wrap gap-2">
          {so.status === "confirmed" && d?.status === "delivered" && (
            <Link href={`/admin/customer-returns/new?order=${so.id}`} className={btn("secondary")}>
              <Undo2 className="size-4" /> <T>{"Customer return"}</T>
              <LinkPending />
            </Link>
          )}
          {canEdit && (
            <Link href={`/admin/sales/${so.id}/edit`} className={btn("secondary")}>
              <Pencil className="size-4" /> <T>{"Edit order"}</T>
              <LinkPending />
            </Link>
          )}
          {canSplitByHand && (
            <SplitInvoice
              id={so.id}
              big
              paid={so.paymentStatus === "paid" || so.paidCents + so.creditAppliedCents > 0}
              lines={items.map((it) => ({ id: it.id, name: it.name, sku: it.sku, qty: it.qty, unit: it.unit, waiting: it.backorderQty, unitPriceCents: it.unitPriceCents }))}
            />
          )}
        <SaleActions id={so.id} status={so.status} paymentStatus={so.paymentStatus} awaitingCard={awaitingCard(so)} card={so.paymentMethod === "card"} recorded={so.paidCents > 0} ship={ship} canCancel={canCancel} isAdmin={me.role === "admin"} pickup={so.pickup} />
        </div>}
      </div>

      {c.heldAt && (so.status === "confirmed" || so.status === "pending" || backOrder) && d?.status !== "delivered" && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <Lock className="size-5 shrink-0 text-red-600" />
          <p className="min-w-0 flex-1">
            <b><T>{"Account locked"}</T></b>{" "}
            <span className="text-red-800/80"><T>{"Don't pack or ship this order until the customer is unlocked."}</T></span>
          </p>
          <Link href={`/admin/customers/${c.id}`} className={btn("secondary", "sm")}><T>{"Open customer"}</T></Link>
        </div>
      )}

      {backOrder && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <PackageOpen className="size-5 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1">
            <b><T>{"Back order: waiting for delivery"}</T></b>{" "}
            <span className="text-amber-900/80">
              {allWaiting ? (
                <T>{"None of it is in stock yet. Goods received come to it in order. No tax invoice until it's sent."}</T>
              ) : waiting > 0 ? (
                <T vars={{ n: waiting }}>{"Some of it is in; {n} still waiting. Check with the customer first: sending it now sends what's in, and the rest stays on a new back order."}</T>
              ) : (
                <T>{"Everything is in stock. Check with the customer they still want it: if so, send it (its tax invoice is issued and it goes to the planner); if not, cancel it and what they paid goes to their store credit."}</T>
              )}
            </span>
          </p>
          {office && (
            <SendBackOrder
              id={so.id}
              today={today}
              customer={c.name}
              canSend={!allWaiting}
              paidCents={(so.paymentStatus === "paid" ? Math.max(0, so.totalCents - so.creditAppliedCents) : so.paidCents) + so.creditAppliedCents}
            />
          )}
        </div>
      )}

      {canSplit && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <PackageOpen className="size-5 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1">
            <b><T vars={{ n: waiting }}>{"{n} waiting for stock"}</T></b>{" "}
            <span className="text-amber-900/80">
              <T>{"They're on this order's tax invoice until they're split off. Split them onto a back order to invoice only what goes now; it happens by itself when the order is shipped."}</T>
            </span>
          </p>
          <SplitWaiting id={so.id} />
        </div>
      )}

      {missed && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <p className="min-w-0 flex-1">
            <b>
              <T>{"Missed its delivery day"}</T> (<Tx>{prettyDate(so.deliveryDate, { weekday: "short", day: "numeric", month: "short" })}</Tx>)
            </b>{" "}
            <span className="text-red-800/80">
              {d?.status === "failed" ? <T>{"The drop failed. Move it to another day to send it again."}</T> : <T>{"It wasn't delivered. Move it to another day, or cancel it."}</T>}
            </span>
          </p>
          {office && <MoveDay id={so.id} today={today} />}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader
            title={<T>{"Items"}</T>}
            action={
              office ? (
                <Link href={`/admin/sales/picklist?ids=${so.id}`} className={btn("secondary", "sm")}>
                  <ClipboardList className="size-3.5" /> {" "}<T>{"Pick list"}</T></Link>
              ) : undefined
            }
          />
          <table className="w-full text-sm">
            <tbody>
              {items.map((it) => {
                const sold = asSold(it);
                return (
                  <tr key={it.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2.5">
                      <p className="font-medium text-slate-900">{it.name}</p>
                      <p className="text-xs text-slate-500">
                        {[it.sku, it.packSize].filter(Boolean).join(" · ")}
                      </p>
                      {it.backorderQty > 0 && so.status !== "cancelled" && (
                        <p className="mt-1">
                          <Badge tone="red">
                            {it.backorderQty === it.qty ? <T>{"Waiting for stock"}</T> : <T vars={{ n: it.backorderQty }}>{"{n} waiting for stock"}</T>}
                          </Badge>
                        </p>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      {sold.qty} <Tx>{sold.unit}</Tx>
                      {sold.units !== null && (
                        <span className="block text-xs text-slate-400">
                          {sold.units} <Tx>{it.unit}</Tx>
                        </span>
                      )}
                      <span className="block text-xs text-slate-400 sm:hidden">@ {aud(sold.priceCents)}</span>
                    </td>
                    {/* Phones: the unit price sits under the quantity, leaving room for the name. */}
                    <td className="hidden px-2 py-2.5 text-right tabular-nums text-slate-500 sm:table-cell">{aud(sold.priceCents)}</td>
                    <td className="px-4 py-2.5 text-right font-medium tabular-nums">{aud(it.lineCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <dl className="space-y-1 border-t border-line px-4 py-3 text-sm">
            {[
              ["Subtotal", aud(so.subtotalCents)],
              ...(so.discountCents ? [[`Promo code ${so.promoCode ?? ""}`, `−${aud(so.discountCents)}`]] : []),
              [so.pickup ? "Pickup" : "Delivery", so.deliveryFeeCents ? aud(so.deliveryFeeCents) : "Free"],
              ["GST", aud(so.gstCents)],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between text-slate-600">
                <dt><T>{k}</T></dt>
                <dd className="tabular-nums"><T>{v}</T></dd>
              </div>
            ))}
            <div className="flex justify-between pt-1 text-base font-semibold">
              <dt><T>{"Total"}</T></dt>
              <dd className="tabular-nums">{aud(so.totalCents)}</dd>
            </div>
            {(so.creditAppliedCents > 0 || so.paidCents > 0) && (
              <>
                {so.creditAppliedCents > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <dt><T>{"Paid with store credit"}</T></dt>
                    <dd className="tabular-nums">−{aud(so.creditAppliedCents)}</dd>
                  </div>
                )}
                {so.paidCents > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <dt><T>{"Payments received"}</T></dt>
                    <dd className="tabular-nums">−{aud(so.paidCents)}</dd>
                  </div>
                )}
                <div className="flex justify-between font-semibold">
                  <dt><T>{"Amount due"}</T></dt>
                  <dd className="tabular-nums">{aud(so.paymentStatus === "unpaid" ? dueCents : 0)}</dd>
                </div>
              </>
            )}
          </dl>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title={<T>{so.pickup ? "Pickup" : "Delivery"}</T>} />
            <div className="space-y-1 p-4 text-sm">
              {so.pickup && (
                <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-900">
                  <Warehouse className="size-3.5 shrink-0" /> <T>{"The customer collects this from the warehouse. It isn't put on a van."}</T>
                </p>
              )}
              <p className="font-medium">{<Tx>{prettyDate(so.deliveryDate)}</Tx>}</p>
              {c.deliveryDays.length > 0 && (
                <p className="text-xs text-slate-500">
                  <T>{"Fixed delivery days"}</T>: {[...c.deliveryDays].sort().map((n) => (
                    <span key={n} className="ml-1">
                      <T>{WEEKDAYS[n - 1]}</T>
                    </span>
                  ))}
                </p>
              )}
              {canMove && (
                <div className="pb-2">
                  <MoveDay id={so.id} today={today} label={so.pickup ? "Change pickup day" : "Change delivery day"} />
                </div>
              )}
              {(so.windowStartMin !== null || so.windowEndMin !== null) && (
                <p className="text-slate-600">
                  <T>{"Window"}</T>{" "}{so.windowStartMin !== null ? formatMinutesClock(so.windowStartMin) : <T>{"any"}</T>} – {so.windowEndMin !== null ? formatMinutesClock(so.windowEndMin) : <T>{"end of day"}</T>}
                </p>
              )}
              <p>{so.pickup ? <T vars={{ name: so.recipient }}>{"Collected by {name}"}</T> : so.recipient}</p>
              <p className="text-slate-600">{so.address}</p>
              {so.phone && <p className="text-slate-600">{so.phone}</p>}
              {so.instructions && <p className="text-slate-600">“{so.instructions}”</p>}
              {so.notes && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-amber-900"><T>{"Note:"}</T>{" "}{so.notes}</p>}
              {/* A pickup is never planned: its state is "Mark collected" above, not a delivery. */}
              {so.pickup ? null : d && !office ? (
                <p className="mt-2 text-xs text-slate-500"><T>{"Delivery"}</T>{" "}{d.orderNumber} · <T>{ORDER_STATUS[d.status].label}</T></p>
              ) : d ? (
                <Link href={`/admin/orders?date=${d.deliveryDate}&q=${encodeURIComponent(d.orderNumber)}`} className={btn("secondary", "sm", "mt-3")}>
                  <Truck className="size-3.5" /> {" "}<T>{"Delivery"}</T>{" "}{d.orderNumber} · <T>{ORDER_STATUS[d.status].label}</T>
                </Link>
              ) : (
                <p className="mt-2 text-xs text-slate-500">{so.status === "pending" ? <T>{"Sent to the planner once confirmed."}</T> : backOrder ? <T>{"Sent to the planner when the back order is sent."}</T> : <T>{"No delivery."}</T>}</p>
              )}
            </div>
          </Card>
          <Card id="payment">
            <CardHeader title={<T>{"Payment"}</T>} />
            <div className="space-y-1 p-4 text-sm">
              <p><T>{PAYMENT_METHOD_LABEL[so.paymentMethod]}</T></p>
              <p className="text-slate-600"><T>{"Account terms:"}</T>{" "}<T>{PAYMENT_TERMS_LABEL[c.paymentTerms]}</T></p>
              {so.dueDate && <p className="text-slate-600"><T>{"Due"}</T>{" "}{<Tx>{prettyDate(so.dueDate)}</Tx>}</p>}
              {so.paidAt && <p className="text-slate-600"><T>{"Paid"}</T>{" "}{fmt.format(so.paidAt)}</p>}
              {so.stripeSessionId && <p className="truncate text-xs text-slate-400"><T>{"Stripe"}</T>{" "}{so.stripeSessionId}</p>}
              {isTestPayment(so.stripeSessionId) && so.paymentStatus === "paid" && (
                <p className="my-2 rounded-lg bg-red-50 px-3 py-2 font-medium text-red-800"><T>{"Test payment: no money came in for this order."}</T></p>
              )}
              {refunds.map((r) => (
                <RefundRow key={r.id} orderId={so.id} refund={{ id: r.id, amount: aud(r.amountCents), status: r.status, when: r.sentAt ? fmt.format(r.sentAt) : null, error: r.error, reference: r.providerId }} canSend={office} />
              ))}
              <p className="pt-1 text-slate-600">
                <T>{"Store credit available:"}</T>{" "}
                <Link href={`/admin/customers/${c.id}#credit`} className="font-medium text-blue-700 hover:underline">{aud(Math.round(credit * 100))}</Link>
              </p>
              {office && so.status !== "cancelled" && so.paymentStatus === "unpaid" && credit > 0 && dueCents > 0 && <ApplyCredit id={so.id} maxCents={Math.min(dueCents, Math.round(credit * 100))} />}
              <Payments
                orderId={so.id}
                payments={payments.map((p) => ({ id: p.id, paidOn: p.paidOn, amountCents: p.amountCents, method: p.method, reference: p.reference, notes: p.notes, by: p.by, removed: !!p.voidedAt, online: paidOnline(so, p) }))}
                dueCents={office && so.status !== "cancelled" && !awaitingCard(so) && so.paymentStatus === "unpaid" ? dueCents : 0}
                today={today}
                canRemove={office}
              />
            </div>
          </Card>
          {returns.length > 0 && (
            <Card>
              <CardHeader title={<T>{"Customer returns"}</T>} />
              <ul className="divide-y divide-line text-sm">
                {returns.map((r) => (
                  <li key={r.id} className="flex items-center justify-between px-4 py-2.5">
                    {office ? <Link href={`/admin/customer-returns/${r.id}`} className="font-medium text-blue-700 hover:underline">{r.returnNumber}</Link> : <span className="font-medium">{r.returnNumber}</span>}
                    <Badge tone={CUSTOMER_RETURN_STATUS[r.status].tone}><Tx>{CUSTOMER_RETURN_STATUS[r.status].label}</Tx></Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {office && <Card>
            <CardHeader title={<T>{"Invoice"}</T>} />
            <InvoiceActions
              id={so.id}
              number={invoiceNo(so.number)}
              confirmed={so.status === "confirmed" && so.invoiceStatus === "final"}
              backOrder={backOrder}
              invoiceDate={so.invoiceStatus === "final" ? invoiceDay(so, s.timezone) : null}
              dateSet={!!so.invoiceDate}
              delivery={delivery}
              sentAt={so.invoiceSentAt ? fmt.format(so.invoiceSentAt) : null}
              sentTo={so.invoiceSentTo}
              changed={so.invoiceChangedAt ? fmt.format(so.invoiceChangedAt) : null}
              changedSinceEmail={!!so.invoiceSentAt && !!so.invoiceChangedAt && so.invoiceChangedAt > so.invoiceSentAt}
              emailTo={emailTo}
              emailEnabled={emailEnabled()}
            />
          </Card>}
        </div>
      </div>
      <div className="mt-4">
        <OrderHistory entries={history.map((h) => ({ ...h, at: fmt.format(h.at) }))} />
      </div>
    </>
  );
}
