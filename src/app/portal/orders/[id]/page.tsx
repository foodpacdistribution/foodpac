import { desc, eq } from "drizzle-orm";
import { RotateCcw, ArrowLeft, FileText, MapPin, Truck, Warehouse } from "lucide-react";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { getCurrentCustomer, requireShopper } from "@/lib/auth/dal";
import { goodsMoving, orderVersion } from "@/lib/customer-order-edit";
import { isHeld } from "@/lib/holds";
import { changeDeadline, customerChangeBlocker } from "@/lib/order-changes";
import { defaultDeliveryFee } from "@/lib/order-totals";
import { catalogFor } from "@/lib/shop";
import { productImageUrl } from "@/lib/product-image";
import { prettyDate } from "@/lib/dates";
import { offerOtherShop } from "@/lib/other-shop";
import { getDb } from "@/lib/db";
import { customerReturns, orderRefunds, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { amountDue, aud, awaitingCard, isPartPaid, PAYMENT_METHOD_LABEL } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { deliveryStatuses } from "@/lib/portal";
import { stripeEnabled } from "@/lib/stripe";
import { siteInfo } from "@/app/(site)/site-info";
import { formatMinutesClock } from "@/lib/time";
import { OrderPill, PaymentPill, Pill, POD_LABEL, WarehousePill } from "../../badges";
import { StageBadge, StageSteps } from "../../stage";
import { returnOptions } from "@/lib/return-requests";
import { toCents } from "@/lib/purchasing/labels";
import { OrderActions } from "./order-actions";
import { ReturnForm } from "./return-form";
import { type EditLine, OrderEditor } from "./order-editor";
import { Pack, T, Tx } from "@/components/i18n";
import { asEntered, asSold, cartonSize } from "@/lib/stock-units";
import { dateFormat, getT, translatedTitle } from "@/lib/i18n/server";

export const generateMetadata = translatedTitle("Order");

/** Where a return stands, in the customer's words. */
const PORTAL_RETURN = { asked: "Waiting for our answer", requested: "Approved: send it back", received: "Goods checked in", completed: "Paid back", cancelled: "Not accepted" } as const;

export default async function SalesOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireShopper();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !user.customerId) notFound();
  const db = await getDb();
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(eq(salesOrders.id, id))
    .limit(1);
  offerOtherShop(user, so?.customerId, `/portal/orders/${id}`);
  if (!so || so.customerId !== user.customerId) notFound();
  const [items, s, delivery] = await Promise.all([
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)),
    getSettings(db),
    deliveryStatuses(db, so.deliveryOrderId ? [so.deliveryOrderId] : []),
  ]);
  const [tr, may, returns, refunds] = await Promise.all([
    getT(),
    returnOptions(db, so),
    db.select().from(customerReturns).where(eq(customerReturns.salesOrderId, so.id)).orderBy(desc(customerReturns.createdAt)),
    db.select().from(orderRefunds).where(eq(orderRefunds.salesOrderId, so.id)).orderBy(desc(orderRefunds.createdAt)),
  ]);
  const day = await dateFormat({ timeZone: s.timezone, dateStyle: "medium" });
  const d = so.deliveryOrderId ? delivery.get(so.deliveryOrderId) : null;
  // With payments recorded, the office cancels it (the money has to go back first).
  const canCancel = so.status !== "cancelled" && so.paidCents === 0 && so.fulfilment === "new" && (!d || d.stage === "received" || d.stage === "scheduled");
  const placed = (await dateFormat({ timeZone: s.timezone, dateStyle: "medium", timeStyle: "short" })).format(so.createdAt);
  const change = await changeable(db, so, items, s);

  return (
    <>
      <Link href="/portal/orders" className="inline-flex items-center gap-1.5 text-sm text-leaf-900/60 hover:text-leaf-900">
        <ArrowLeft className="size-4" /> {" "}<T>{"All orders"}</T></Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight"><T>{"Order"}</T>{" "}{so.number}</h1>
          <p className="mt-0.5 text-sm text-leaf-900/60"><T>{"Placed"}</T>{" "}{placed}</p>
        </div>
        <OrderActions id={so.id} canCancel={canCancel} canPay={so.status === "pending" && so.paymentMethod === "card" && so.paymentStatus !== "paid" && stripeEnabled()} paid={so.paymentMethod === "card" && so.paymentStatus === "paid" ? { amount: aud(amountDue(so)), how: tr("online") } : null} />
        {may && <ReturnForm orderId={so.id} lines={may.lines} mind={may.mind} mindUntil={prettyDate(may.mindUntil, { day: "numeric", month: "short" })} canRefund={may.canRefund} original={tr(so.paymentMethod === "card" ? "online" : PAYMENT_METHOD_LABEL[so.paymentMethod])} />}
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
        <Status label={<T>{"Order"}</T>}>
          <OrderPill s={so.status} />
        </Status>
        <Status label={<T>{"Payment"}</T>}>
          {isPartPaid(so) ? <Pill tone="amber"><T>{"Part paid"}</T></Pill> : <PaymentPill s={so.paymentStatus} />}
        </Status>
        <Status label={<T>{"Warehouse"}</T>}>{so.status === "cancelled" ? <Pill tone="slate">—</Pill> : <WarehousePill s={so.fulfilment} />}</Status>
        {so.pickup ? (
          // Collected from the warehouse: the office marks it collected (as delivered) when it's picked up.
          <Status label={<T>{"Pickup"}</T>}>
            {so.status === "cancelled" ? <Pill tone="slate">—</Pill> : d?.stage === "delivered" ? <Pill tone="green"><T>{"Collected"}</T></Pill> : <Pill tone="slate"><T>{"To collect"}</T></Pill>}
          </Status>
        ) : (
          <Status label={<T>{"Delivery"}</T>}>{d ? <StageBadge stage={d.stage} /> : <Pill tone="slate">{so.status === "cancelled" ? "—" : <T>{"Waiting"}</T>}</Pill>}</Status>
        )}
        <Status label={<T>{"Proof of delivery"}</T>}>{d && !so.pickup ? <Pill tone={POD_LABEL[d.pod].tone}>{<Tx>{POD_LABEL[d.pod].label}</Tx>}</Pill> : <Pill tone="slate">—</Pill>}</Status>
      </div>

      {d && so.status !== "cancelled" && !so.pickup && (
        <div className="mt-4 rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-5">
          <StageSteps stage={d.stage} />
          <Link
            href={`/portal/track/${so.deliveryOrderId}`}
            className="mt-5 flex items-center justify-center gap-2 border-t border-leaf-950/8 pt-4 text-sm font-semibold text-leaf-800 transition-colors hover:text-leaf-950"
          >
            <Truck className="size-4" />
            {d.stage === "out_for_delivery" ? <T>{"Track the van live"}</T> : d.stage === "delivered" ? <T>{"See photo, signature and route"}</T> : <T>{"Delivery details"}</T>}
          </Link>
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        {(() => {
          const lines = (
        <section className="overflow-hidden rounded-2xl bg-white/70 ring-1 ring-leaf-950/8">
              <table className="w-full text-sm">
                <thead className="bg-leaf-50/60 text-left text-xs text-leaf-900/60">
                  <tr>
                    <th className="px-4 py-2.5 font-medium"><T>{"Product"}</T></th>
                    <th className="px-2 py-2.5 text-right font-medium"><T>{"Qty"}</T></th>
                    <th className="px-2 py-2.5 text-right font-medium"><T>{"Price"}</T></th>
                    <th className="px-4 py-2.5 text-right font-medium"><T>{"Total"}</T></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    const sold = asSold(it);
                    return (
                      <tr key={it.id} className="border-t border-leaf-950/5">
                        <td className="px-4 py-3">
                          <p className="font-medium">{it.name}</p>
                          <p className="text-xs text-leaf-900/50">
                            {it.sku}{it.sku && it.packSize && " · "}{it.packSize && <Pack>{it.packSize}</Pack>}
                          </p>
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">
                          {sold.qty} <span className="text-xs text-leaf-900/50"><Tx>{sold.unit}</Tx></span>
                          {sold.units !== null && (
                            <span className="block text-xs text-leaf-900/50">
                              {sold.units} <Tx>{it.unit}</Tx>
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-3 text-right tabular-nums">{aud(sold.priceCents)}</td>
                        <td className="px-4 py-3 text-right font-medium tabular-nums">{aud(it.lineCents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <dl className="space-y-1 border-t border-leaf-950/10 px-4 py-3 text-sm">
                <Row label={<T>{"Subtotal"}</T>} value={aud(so.subtotalCents)} />
                {so.discountCents > 0 && <Row label={<T vars={{ code: so.promoCode ?? "" }}>{"Promo code {code}"}</T>} value={`−${aud(so.discountCents)}`} />}
                <Row label={<T>{so.pickup ? "Pickup" : "Delivery"}</T>} value={so.deliveryFeeCents ? aud(so.deliveryFeeCents) : "Free"} />
                <Row label={<T>{"GST"}</T>} value={aud(so.gstCents)} />
                <Row label={<T>{"Total"}</T>} value={aud(so.totalCents)} strong />
                {so.creditAppliedCents > 0 && <Row label={<T>{"Paid with store credit"}</T>} value={`−${aud(so.creditAppliedCents)}`} />}
                {so.paidCents > 0 && <Row label={<T>{"Payments received"}</T>} value={`−${aud(so.paidCents)}`} />}
                {isPartPaid(so) && <Row label={<T>{"Amount due"}</T>} value={aud(amountDue(so))} strong />}
              </dl>
            </section>
          );
          return change.editor ? (
            <OrderEditor {...change.editor}>{lines}</OrderEditor>
          ) : (
            <div className="space-y-3">
              {change.note && <p className="rounded-xl bg-leaf-950/[0.03] px-4 py-2.5 text-sm text-leaf-900/70"><T>{change.note}</T></p>}
              {lines}
            </div>
          );
        })()}
        <section className="space-y-4">
          {(returns.length > 0 || refunds.length > 0) && (
            <div className="rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-5 text-sm">
              <h2 className="flex items-center gap-1.5 font-semibold">
                <RotateCcw className="size-4 text-leaf-700" /> <T>{"Returns and money back"}</T>
              </h2>
              <ul className="mt-2 space-y-3">
                {refunds.map((r) => (
                  <li key={r.id}>
                    <p className="flex justify-between gap-3 font-medium">
                      <span>{r.status === "sent" ? <T>{"Refund sent"}</T> : <T>{"Refund being arranged"}</T>}</span>
                      <span className="tabular-nums">{aud(r.amountCents)}</span>
                    </p>
                    <p className="text-xs text-leaf-900/60">
                      {r.status === "sent" && r.sentAt ? (
                        <T vars={{ day: day.format(r.sentAt) }}>{"Sent {day} to how you paid. Banks usually take 5 to 10 business days to show it."}</T>
                      ) : (
                        <T>{"We're sending it back to how you paid."}</T>
                      )}
                    </p>
                  </li>
                ))}
                {returns.map((r) => (
                  <li key={r.id}>
                    <p className="flex justify-between gap-3">
                      <span className="font-medium">
                        {r.returnNumber} · <T>{PORTAL_RETURN[r.status]}</T>
                      </span>
                      <span className="tabular-nums">{aud(toCents(r.status === "completed" ? r.refundAmount + r.creditAmount : r.total))}</span>
                    </p>
                    {r.status === "completed" && r.creditAmount > 0 && (
                      <p className="text-xs text-leaf-900/60"><T vars={{ amount: aud(toCents(r.creditAmount)) }}>{"{amount} is in your store credit."}</T></p>
                    )}
                    {r.answer && <p className="mt-0.5 text-xs whitespace-pre-line text-leaf-900/70">{r.answer}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {so.pickup ? (
            <div className="rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-5 text-sm">
              <h2 className="flex items-center gap-1.5 font-semibold">
                <Warehouse className="size-4 text-leaf-700" /> {" "}<T>{"Pickup"}</T></h2>
              <p className="mt-2">{so.address}</p>
              <p className="text-leaf-900/70"><T vars={{ hours: tr(siteInfo(s).hours) }}>{"Open {hours}"}</T></p>
              <p className="mt-2 text-leaf-900/70"><T vars={{ name: so.recipient }}>{"Collected by {name}"}</T></p>
              {so.phone && <p className="text-leaf-900/70">{so.phone}</p>}
              <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(so.address)}`} target="_blank" rel="noreferrer" className="mt-3 inline-flex text-sm font-semibold text-leaf-700 hover:underline">
                <T>{"Map"}</T></a>
            </div>
          ) : (
          <div className="rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-5 text-sm">
            <h2 className="flex items-center gap-1.5 font-semibold">
              <MapPin className="size-4 text-leaf-700" /> {" "}<T>{"Delivery"}</T></h2>
            <p className="mt-2">{<Tx>{prettyDate(so.deliveryDate)}</Tx>}</p>
            {(so.windowStartMin !== null || so.windowEndMin !== null) && (
              <p className="text-leaf-900/70">
                <T>{"Window"}</T>{" "}{so.windowStartMin !== null ? formatMinutesClock(so.windowStartMin) : <T>{"any time"}</T>} – {so.windowEndMin !== null ? formatMinutesClock(so.windowEndMin) : <T>{"end of day"}</T>}
              </p>
            )}
            <p className="mt-2">{so.recipient}</p>
            <p className="text-leaf-900/70">{so.address}</p>
            {so.phone && <p className="text-leaf-900/70">{so.phone}</p>}
            {so.instructions && <p className="mt-2 text-leaf-900/70">“{so.instructions}”</p>}
          </div>
          )}
          <div className="rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-5 text-sm">
            <h2 className="flex items-center gap-1.5 font-semibold">
              <FileText className="size-4 text-leaf-700" /> {" "}<T>{"Payment"}</T></h2>
            <p className="mt-2"><Tx>{PAYMENT_METHOD_LABEL[so.paymentMethod]}</Tx></p>
            {so.dueDate && so.paymentStatus === "unpaid" && <p className="text-leaf-900/70"><T>{"Due"}</T>{" "}{<Tx>{prettyDate(so.dueDate)}</Tx>}</p>}
            {(so.paymentMethod === "bank_transfer" || (so.paymentMethod === "card" && !awaitingCard(so))) && so.paymentStatus === "unpaid" && so.status !== "cancelled" && (
              <p className="mt-2 rounded-xl bg-[#f5f1e8] p-3 text-xs whitespace-pre-wrap text-leaf-900/80">
                {s.bankDetails || <T>{"Our team will send you our bank details."}</T>}
                {"\n"}<T>{"Reference:"}</T>{" "}{so.number}
              </p>
            )}
            <Link href={`/portal/orders/${so.id}/invoice`} className="mt-3 inline-flex text-sm font-semibold text-leaf-700 hover:underline">
              {so.invoiceStatus === "final" ? <T>{"View tax invoice"}</T> : <T>{"View order"}</T>}</Link>
          </div>
        </section>
      </div>
    </>
  );
}

/**
 * Whether the customer can still change this order here (on the day they placed it, unpaid, not
 * being packed), and what the editor needs; otherwise, for an order placed today, why not.
 */
async function changeable(db: Awaited<ReturnType<typeof getDb>>, so: typeof salesOrders.$inferSelect, items: (typeof salesOrderItems.$inferSelect)[], s: Awaited<ReturnType<typeof getSettings>>) {
  const now = new Date();
  const deadline = changeDeadline(so.createdAt, s.timezone);
  const blocked = customerChangeBlocker(so, await goodsMoving(db, so.deliveryOrderId), s.timezone, now);
  const viewer = await getCurrentCustomer();
  // Locked by the office: the notice at the top of the page says so.
  if (viewer && isHeld(viewer.customer)) return { editor: null, note: null };
  if (blocked || !viewer || items.some((i) => !i.productId)) {
    // Only said on the day: after that, nobody expects to change it.
    const say = blocked && now < deadline && so.status !== "cancelled" ? blocked : null;
    return { editor: null, note: say };
  }
  const today = new Map((await catalogFor(db, viewer.customer, items.map((i) => i.productId!))).map((p) => [p.id, p]));
  const lines: EditLine[] = items.map((it) => {
    const p = today.get(it.productId!);
    const e = asEntered(it);
    const byCarton = e.by === "carton";
    return {
      productId: it.productId!,
      name: it.name,
      sku: it.sku,
      packSize: it.packSize,
      unit: it.unit,
      minQty: p?.minQty ?? 1,
      stock: p?.stock ?? 0,
      gst: it.gst,
      // Switching between loose and cartons needs the carton size and a carton price today.
      per: byCarton ? it.perCarton : p && p.cartonPriceCents !== null ? cartonSize(p.packSize, p.unit) : null,
      image: p?.hasImage ? productImageUrl(p) : null,
      qty: e.qty,
      byCarton,
      was: { qty: e.qty, byCarton, priceCents: e.unitPriceCents },
      unitCents: p?.priceCents ?? null,
      cartonCents: p?.cartonPriceCents ?? null,
    };
  });
  // A pickup's fee stays at nothing, as one set by hand does.
  const setByHand = so.pickup || so.deliveryFeeCents !== defaultDeliveryFee(so.subtotalCents, s);
  return {
    note: null,
    editor: {
      orderId: so.id,
      seen: orderVersion(so, items),
      deadline: deadline.toISOString(),
      serverNow: now.toISOString(),
      lines,
      fee: { feeCents: s.deliveryFeeCents, freeOverCents: s.freeDeliveryOverCents, setByHand: setByHand ? so.deliveryFeeCents : null },
      discount: { percentBp: so.promoPercentBp, amountCents: so.discountCents },
      totalCents: so.totalCents,
      minOrderCents: s.minOrderCents,
    },
  };
}

function Status({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl bg-white/70 px-3.5 py-2.5 ring-1 ring-leaf-950/8 sm:px-4 sm:py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-leaf-900/45">{<Tx>{label}</Tx>}</p>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

function Row({ label, value, strong }: { label: React.ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "pt-1 font-display text-base font-semibold" : "text-leaf-900/70"}`}>
      <dt>{<Tx>{label}</Tx>}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
