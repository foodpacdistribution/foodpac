"use client";

import { AlertTriangle, ArrowLeft, Check, FilePen, FileText, Minus, Plus, Save, Search, Trash2, Truck, UserRound, Warehouse } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { createOrderForCustomer, type StaffOrderPayload, updateOrderForCustomer } from "@/app/actions/sales";
import { deleteOrderDraft, saveOrderDraft } from "@/app/actions/order-drafts";
import { AddressInput } from "@/components/address-input";
import { FormError } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, CardHeader, cx, Field, inputCls } from "@/components/ui";
import type { OrderDraftData, PaymentMethod, PaymentTerms } from "@/lib/db/schema";
import { aud, PAYMENT_TERMS_LABEL } from "@/lib/money";
import { defaultDeliveryFee, discountAfterChange, orderTotals, waitingFor } from "@/lib/order-totals";
import { cartonPrice, cartonSize, formatCartons } from "@/lib/stock-units";
import { minutesToInput } from "@/lib/time";
import { prettyDate } from "@/lib/dates";
import { matchProducts } from "@/lib/search-match";

export type FormCustomer = {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTerms: PaymentTerms;
  approved: boolean;
  /** An unused first-order offer (taken off on the server if this is their first order). */
  firstOrderOffer?: { minCents: number; offCents: number } | null;
  /** Fixed delivery days: the next of them, for a new order's day. Null = the usual next day. */
  nextDay?: string | null;
  /** Must pay before ordering: no invoice, and the order waits until the payment is recorded. */
  mustPayFirst?: boolean;
  /** Account locked by the office: no new order can be placed. */
  held?: boolean;
};
export type FormProduct = { id: string; sku: string; name: string; packSize: string; unit: string; priceCents: number; cartonPriceCents: number | null; gst: boolean; stock: number; minQty: number; active: boolean; waiting: number };

/** `by: "carton"`: the quantity is whole cartons and the price is per carton. */
export type SellBy = "unit" | "carton";

/**
 * A line switched between units and whole cartons, keeping about the same amount of goods and the
 * same price per unit. `fresh` is the customer's price for the new way, for lines not priced by hand.
 */
export function switchSellBy(l: { q: number; cents: number | null; priceTouched: boolean }, per: number, by: SellBy, fresh: number) {
  const qty = by === "carton" ? Math.max(1, Math.round(l.q / per)) : l.q * per;
  const price = !l.priceTouched || l.cents === null ? fresh : by === "carton" ? l.cents * per : Math.round(l.cents / per);
  return { by, qty: String(qty), price: dollars(price) };
}

/** Units or whole cartons, on a line of the order or quote form. */
export function SellByToggle({ unit, per, by, onChange }: { unit: string; per: number; by: SellBy; onChange: (by: SellBy) => void }) {
  const tr = useT();
  return (
    <div role="radiogroup" aria-label={tr("Order by")} className="mt-1.5 inline-flex rounded-lg border border-line bg-white p-0.5 text-xs">
      {(["unit", "carton"] as const).map((b) => (
        <button
          key={b}
          type="button"
          role="radio"
          aria-checked={by === b}
          onClick={() => by !== b && onChange(b)}
          className={cx("rounded-md px-2.5 py-1", by === b ? "bg-blue-600 font-medium text-white" : "text-slate-600 hover:bg-slate-50")}
        >
          {b === "unit" ? tr("By the {unit}", { unit: tr(unit) }) : tr("By the carton ({n})", { n: per })}
        </button>
      ))}
    </div>
  );
}
type Line = { key: string; productId: string; qty: string; price: string; priceTouched: boolean; by: SellBy };

/** A customer's saved draft: what the form held, who saved it and when (day and clock, in the business's time zone). */
export type FormDraft = { data: OrderDraftData; savedBy: string | null; savedOn: string; savedAt: string };

export type OrderFormProps = {
  mode: "new" | "edit";
  customers: FormCustomer[];
  products: FormProduct[];
  /** customerId → productId → their own price. */
  prices: Record<string, Record<string, number>>;
  /** customerId → store credit they can spend, in cents. */
  credits: Record<string, number>;
  /** New order: start with this customer chosen. */
  initialCustomerId?: string;
  /** New order: start with these products on it (from "Worth offering" on a customer's page). */
  startProducts?: string[];
  /** New order: replacement goods for this customer return (its credit is used). */
  exchangeReturnId?: string;
  /** New order: made from this accepted quote (its customer, lines, prices and delivery fee). */
  quote?: { id: string; number: string; customerId: string; deliveryFeeCents: number; lines: { productId: string; qty: number; unitPriceCents: number; by?: SellBy }[] };
  fees: { deliveryFeeCents: number; freeDeliveryOverCents: number };
  /** The warehouse address customers collect pickups from; null = pickup isn't offered. */
  pickupAt?: string | null;
  today: string;
  idempotencyKey?: string;
  /** Edit: the order as it is now. `reserved` is stock this order already holds, per product. */
  order?: {
    id: string;
    number: string;
    customerId: string;
    deliveryDate: string;
    recipient: string;
    phone: string | null;
    address: string;
    instructions: string | null;
    windowStartMin: number | null;
    windowEndMin: number | null;
    notes: string | null;
    deliveryFeeCents: number;
    /** A promotion code the customer used: its discount follows the goods. */
    promoCode: string | null;
    promoPercentBp: number | null;
    discountCents: number;
    /** The customer collects it from the warehouse. */
    pickup: boolean;
    /** Received for it so far (by card, transfer…), and store credit used on it. */
    paidCents: number;
    creditAppliedCents: number;
    lines: { productId: string; qty: number; unitPriceCents: number; by?: SellBy }[];
    reserved: Record<string, number>;
    /** Why the delivery day, time and address can't change (the goods have gone), or null. */
    deliveryLocked?: string | null;
  };
  defaultDate: string;
  /** Where "back" goes, when not the sales orders list (sales staff don't have it). */
  backHref?: string;
  /** New order: customerId → the draft saved for them, picked up when they're chosen. */
  drafts?: Record<string, FormDraft>;
};

const dollars = (c: number) => (c / 100).toFixed(2);
const toCents = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};
let seq = 0;
const nextKey = () => `l${++seq}`;

export function OrderForm(p: OrderFormProps) {
  const tr = useT();
  const router = useRouter();
  const o = p.order;
  const fromQuote = !o ? p.quote : undefined;
  // Opened for a given customer (an exchange from a customer return, or an accepted quote): start with them chosen.
  const startId = fromQuote?.customerId ?? p.initialCustomerId;
  const start0 = !o && startId ? (p.customers.find((x) => x.id === startId) ?? null) : null;
  const [customerId, setCustomerId] = useState(o?.customerId ?? start0?.id ?? "");
  const customer = p.customers.find((c) => c.id === customerId) ?? null;
  const priceFor = (cid: string, productId: string) => p.prices[cid]?.[productId] ?? p.products.find((x) => x.id === productId)?.priceCents ?? 0;
  /** A carton at the customer's carton price (see cartonPrice); staff can change it on the line. */
  const linePrice = (cid: string, productId: string, by: SellBy) => {
    const fp = p.products.find((x) => x.id === productId);
    const per = by === "carton" && fp ? cartonSize(fp.packSize, fp.unit) : null;
    return cartonPrice(priceFor(cid, productId), per, fp?.cartonPriceCents) ?? priceFor(cid, productId);
  };

  // Drafts belong to a plain new order: not an edit, a quote's order or an exchange.
  const draftable = p.mode === "new" && !fromQuote && !p.exchangeReturnId;
  const draftOf = (cid: string) => (draftable ? p.drafts?.[cid] : undefined);
  /** What a draft puts in the form, for that customer as they are now. */
  const fromDraft = (c: FormCustomer, d: OrderDraftData) => ({
    lines: d.lines
      .filter((l) => p.products.some((x) => x.id === l.productId))
      // Prices not typed by hand follow the customer's prices as they are today.
      .map((l) => ({ key: nextKey(), ...l, price: l.priceTouched ? l.price : dollars(linePrice(c.id, l.productId, l.by)) })),
    // A day that has gone by moves to the next one they can have.
    delivery: { ...d.delivery, deliveryDate: d.delivery.deliveryDate >= p.today ? d.delivery.deliveryDate : (c.nextDay ?? p.defaultDate) },
    method: (c.mustPayFirst ? "bank_transfer" : d.method) as PaymentMethod,
    fee: d.fee,
  });
  // Opened for a customer with a draft (and nothing else to start with): carry on from it.
  const startDraft = start0 && !p.startProducts?.length ? draftOf(start0.id) : undefined;
  const start1 = start0 && startDraft ? fromDraft(start0, startDraft.data) : null;
  /** The draft the form is carrying on from, or "saved" once one was saved here. */
  const [draft, setDraft] = useState<FormDraft | "saved" | null>(startDraft ?? null);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [savingDraft, startDraftSave] = useTransition();

  const [lines, setLines] = useState<Line[]>(
    () =>
      start1?.lines ??
      (o ?? fromQuote)?.lines
        .filter((l) => p.products.some((x) => x.id === l.productId))
        .map((l) => ({ key: nextKey(), productId: l.productId, qty: String(l.qty), price: dollars(l.unitPriceCents), priceTouched: true, by: l.by ?? "unit" })) ??
      (p.startProducts ?? [])
        .map((id) => p.products.find((x) => x.id === id))
        .filter((x) => x !== undefined)
        .map((x) => ({ key: nextKey(), productId: x.id, qty: String(Math.max(1, x.minQty)), price: dollars(priceFor(start0?.id ?? "", x.id)), priceTouched: false, by: "unit" as const })),
  );
  const [delivery, setDelivery] = useState(start1?.delivery ?? {
    deliveryDate: o?.deliveryDate ?? start0?.nextDay ?? p.defaultDate,
    recipient: o?.recipient ?? start0?.name ?? "",
    phone: o?.phone ?? start0?.phone ?? "",
    // A pickup carries the warehouse's address: the customer's own is ready in case it's delivered after all.
    address: (o?.pickup ? start0?.address : o?.address) ?? start0?.address ?? "",
    instructions: o?.instructions ?? "",
    windowStart: minutesToInput(o?.windowStartMin ?? null),
    windowEnd: minutesToInput(o?.windowEndMin ?? null),
    notes: o?.notes ?? (fromQuote ? `From quote ${fromQuote.number}` : ""),
    pickup: o?.pickup ?? false,
  });
  // Collected from the warehouse: no fee, no address or time to ask for.
  const pickup = !!delivery.pickup;
  const [method, setMethod] = useState<PaymentMethod>(start1?.method ?? (start0?.paymentTerms === "prepay" || start0?.mustPayFirst ? "bank_transfer" : "invoice"));
  const [fee, setFee] = useState<string | null>(o ? dollars(o.deliveryFeeCents) : fromQuote ? dollars(fromQuote.deliveryFeeCents) : (start1?.fee ?? null));
  const [emailCustomer, setEmailCustomer] = useState(true);
  // Store credit towards a new order: on by default for an exchange.
  const [useCredit, setUseCredit] = useState(!!p.exchangeReturnId);
  const [creditInput, setCreditInput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const product = (id: string) => p.products.find((x) => x.id === id)!;
  const parsed = lines.map((l) => {
    const lp = product(l.productId);
    const q = Math.max(0, Math.round(Number(l.qty) || 0));
    const per = cartonSize(lp.packSize, lp.unit);
    const byCarton = l.by === "carton" && per !== null;
    // Stock is kept in units: a carton line takes `per` units for each carton.
    return { ...l, p: lp, q, per, byCarton, units: byCarton ? q * per : q, cents: toCents(l.price) };
  });
  const subtotal = parsed.reduce((t, l) => t + l.q * (l.cents ?? 0), 0);
  const autoFee = defaultDeliveryFee(subtotal, p.fees);
  const feeCents = pickup ? 0 : fee === null ? autoFee : (toCents(fee) ?? 0);
  const totals = orderTotals(
    parsed.map((l) => ({ qty: l.q, unitPriceCents: l.cents ?? 0, gst: l.p.gst })),
    feeCents,
    o ? discountAfterChange(o, subtotal) : 0,
  );
  const creditAvailable = p.mode === "new" && customerId ? (p.credits[customerId] ?? 0) : 0;
  const creditMax = Math.min(creditAvailable, totals.totalCents);
  const creditCents = useCredit && creditMax > 0 ? Math.min(creditMax, creditInput === null ? creditMax : (toCents(creditInput) ?? 0)) : 0;
  // Editing an order money came in for: what this change leaves to pay, or gives back as store credit.
  const settledCents = o ? o.paidCents + o.creditAppliedCents : 0;
  const waitingLines = parsed.filter((l) => waitingFor(l.units, l.p.stock + (o?.reserved[l.productId] ?? 0)) > 0);

  const pickCustomer = (c: FormCustomer) => {
    setCustomerId(c.id);
    setCreditInput(null);
    // A new order goes on the customer's fixed day when they have one; an edited one keeps its day.
    setDelivery((d) => ({ ...d, recipient: c.name, phone: c.phone ?? "", address: c.address ?? "", ...(!o && { deliveryDate: c.nextDay ?? p.defaultDate }) }));
    setMethod(c.paymentTerms === "prepay" || c.mustPayFirst ? "bank_transfer" : "invoice");
    setEmailCustomer(!!c.email);
    // Lines not priced by hand follow the new customer's prices.
    setLines((ls) => ls.map((l) => (l.priceTouched ? l : { ...l, price: dollars(linePrice(c.id, l.productId, l.by)) })));
    // A customer with a draft: carry on where it was left.
    const d = draftOf(c.id);
    setDraft(d ?? null);
    setDraftNote(null);
    if (d) {
      const f = fromDraft(c, d.data);
      setLines(f.lines);
      setDelivery(f.delivery);
      setMethod(f.method);
      setFee(f.fee);
    }
  };

  const saveDraft = () => {
    setError(null);
    if (!customerId) return setError(tr("Choose a customer."));
    const data: OrderDraftData = {
      lines: lines.map(({ productId, qty, price, priceTouched, by }) => ({ productId, qty, price, priceTouched, by })),
      delivery,
      method: method === "bank_transfer" ? "bank_transfer" : "invoice",
      fee,
    };
    startDraftSave(async () => {
      const r = await saveOrderDraft(customerId, data);
      if (!r.ok) return setError(r.error);
      setDraft("saved");
      setDraftNote(tr("Draft saved. Choose this customer for a new order to carry on."));
    });
  };

  /** Throws the draft away and starts the order afresh for the same customer. */
  const discardDraft = () => {
    if (!customer || !confirm(tr("Throw this draft away and start a fresh order?"))) return;
    startDraftSave(async () => {
      const r = await deleteOrderDraft(customer.id);
      if (!r.ok) return setError(r.error);
      setDraft(null);
      setDraftNote(null);
      setLines([]);
      setFee(null);
      setDelivery({ deliveryDate: customer.nextDay ?? p.defaultDate, recipient: customer.name, phone: customer.phone ?? "", address: customer.address ?? "", instructions: "", windowStart: "", windowEnd: "", notes: "", pickup: false });
      setMethod(customer.paymentTerms === "prepay" || customer.mustPayFirst ? "bank_transfer" : "invoice");
    });
  };
  const addProduct = (fp: FormProduct) => {
    setLines((ls) => {
      // The product entered last goes to the top, so it's in view (one already on the order moves up, one more of it).
      const have = ls.find((l) => l.productId === fp.id);
      if (have) return [{ ...have, qty: String((Number(have.qty) || 0) + Math.max(1, fp.minQty)) }, ...ls.filter((l) => l !== have)];
      return [{ key: nextKey(), productId: fp.id, qty: String(Math.max(1, fp.minQty)), price: dollars(priceFor(customerId, fp.id)), priceTouched: false, by: "unit" }, ...ls];
    });
  };
  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const sellBy = (l: (typeof parsed)[number], by: SellBy) => l.per && setLine(l.key, switchSellBy(l, l.per, by, linePrice(customerId, l.productId, by)));

  const submit = () => {
    setError(null);
    if (!customerId) return setError(tr("Choose a customer."));
    if (!parsed.length) return setError(tr("Add at least one product."));
    if (parsed.some((l) => l.cents === null)) return setError(tr("Prices must be $0 or more."));
    const payload: StaffOrderPayload = {
      customerId,
      method,
      ...delivery,
      pickup,
      deliveryFee: dollars(feeCents),
      lines: parsed.map((l) => ({ productId: l.productId, qty: l.q, unitPrice: l.price, by: l.byCarton ? ("carton" as const) : ("unit" as const) })),
      emailCustomer: p.mode === "new" && emailCustomer,
      idempotencyKey: p.idempotencyKey ?? "",
      creditCents,
      exchangeReturnId: p.exchangeReturnId,
      quoteId: fromQuote?.id,
    };
    start(async () => {
      if (p.mode === "new") {
        const r = await createOrderForCustomer(payload);
        // The order is placed: its draft is done with.
        if (r.ok && draft) await deleteOrderDraft(customerId);
        if (r.ok && r.data) router.push(`/admin/sales/${r.data.id}`);
        else if (!r.ok) setError(r.error);
      } else {
        const r = await updateOrderForCustomer(o!.id, payload);
        if (r.ok) router.push(`/admin/sales/${o!.id}`);
        else setError(r.error);
      }
    });
  };

  const back = o ? `/admin/sales/${o.id}` : (p.backHref ?? "/admin/sales");
  return (
    <>
      <Link href={back} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> {o ? tr("Order {number}", { number: o.number }) : p.backHref ? tr("Back") : tr("Sales")}
      </Link>
      <h1 className="mb-5 text-xl font-semibold tracking-tight text-slate-900">{o ? tr("Edit order {number}", { number: o.number }) : tr("New order")}</h1>
      {fromQuote && (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900 ring-1 ring-blue-200">
          <FileText className="mt-0.5 size-4 shrink-0" />
          {tr("From quote {number}: the quoted products and prices are filled in. Choose the delivery date, check stock, then place the order. The quote is marked accepted.", { number: fromQuote.number })}
        </p>
      )}

      {draft && draft !== "saved" && customer && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900 ring-1 ring-violet-200">
          <FilePen className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {tr("Carrying on from the draft saved {when}", { when: `${tr(prettyDate(draft.savedOn, { day: "numeric", month: "short" }))} ${tr(draft.savedAt)}` })}
            {draft.savedBy && ` · ${draft.savedBy}`}
          </span>
          <button type="button" disabled={savingDraft} onClick={discardDraft} className={btn("ghost", "sm", "text-violet-800 hover:bg-violet-100")}>
            {tr("Discard draft")}
          </button>
        </div>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader title={tr("Customer")} />
            <div className="p-4">
              {customer ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">
                      {customer.name} <span className="font-mono text-xs font-normal text-slate-500">{customer.code}</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      {[customer.phone, customer.email].filter(Boolean).join(" · ") || tr("No contact details")} · {tr(PAYMENT_TERMS_LABEL[customer.paymentTerms])}
                    </p>
                    {!customer.approved && <Badge tone="amber" className="mt-1.5">{tr("Not yet approved for the shop")}</Badge>}
                    {customer.held && <p className="mt-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 ring-1 ring-red-200">{tr("This customer's account is locked: no new orders, and nothing ships until the office unlocks it.")}</p>}
                  </div>
                  {p.mode === "new" && !fromQuote && (
                    <button className={btn("ghost", "sm")} onClick={() => setCustomerId("")}>
                      {tr("Change")}
                    </button>
                  )}
                </div>
              ) : (
                <CustomerPicker customers={p.customers} onPick={pickCustomer} drafted={draftable ? p.drafts : undefined} />
              )}
            </div>
          </Card>

          <Card className="overflow-visible">
            <CardHeader title={tr("Products")} subtitle={tr("Out-of-stock products can still be ordered: they wait for stock, and the Products page shows who's waiting.")} />
            <div className="p-4">
              <ProductPicker products={p.products} onPick={addProduct} />
            </div>
            {parsed.length > 0 && (
              <ul className="divide-y divide-line border-t border-line">
                {parsed.map((l) => {
                  const avail = l.p.stock + (o?.reserved[l.productId] ?? 0);
                  const wait = waitingFor(l.units, avail);
                  // Counts in cartons and packs on a carton line, so they read the same way as the quantity.
                  const n = (units: number) => (l.byCarton ? formatCartons(units, l.per) : units);
                  return (
                    <li key={l.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_7.5rem_5.5rem_2rem]">
                      <div className="col-span-2 min-w-0 sm:col-span-1">
                        <p title={l.p.name} className="line-clamp-2 text-sm font-medium break-words text-slate-900">
                          {l.p.name}
                          {!l.p.active && <Badge className="ml-1.5">{tr("Hidden in shop")}</Badge>}
                        </p>
                        <p className="text-xs text-slate-500">
                          {l.p.sku} · {l.p.packSize || l.p.unit}
                        </p>
                        {l.per && <SellByToggle unit={l.p.unit} per={l.per} by={l.by} onChange={(by) => sellBy(l, by)} />}
                        <p className={cx("mt-0.5 flex items-center gap-1 text-xs", wait ? (avail <= 0 ? "text-red-600" : "text-amber-700") : "text-slate-500")}>
                          {wait > 0 && <AlertTriangle className="size-3 shrink-0" />}
                          {wait === 0
                            ? tr("{n} in stock", { n: n(avail) })
                            : avail <= 0
                              ? tr("Out of stock: all {n} will wait for stock", { n: n(wait) })
                              : tr("{a} in stock: {n} will wait for stock", { a: n(avail), n: n(wait) })}
                          {l.p.waiting > 0 && <span className="text-slate-400"> · {tr("{n} already waiting", { n: l.p.waiting })}</span>}
                        </p>
                      </div>
                      <div className="flex h-9 items-center rounded-lg border border-line bg-white">
                        <button type="button" aria-label={tr("Less")} className="grid size-8 place-items-center text-slate-500" onClick={() => setLine(l.key, { qty: String(Math.max(1, l.q - 1)) })}>
                          <Minus className="size-3.5" />
                        </button>
                        <input
                          aria-label={tr("Quantity")}
                          inputMode="numeric"
                          value={l.qty}
                          onChange={(e) => setLine(l.key, { qty: e.target.value.replace(/\D/g, "") })}
                          className="w-full min-w-0 bg-transparent text-center text-sm font-semibold tabular-nums outline-none"
                        />
                        <button type="button" aria-label={tr("More")} className="grid size-8 place-items-center text-slate-500" onClick={() => setLine(l.key, { qty: String(l.q + 1) })}>
                          <Plus className="size-3.5" />
                        </button>
                      </div>
                      <label className="relative">
                        <span className="sr-only">{l.byCarton ? tr("Price per carton") : tr("Unit price")}</span>
                        <span className="pointer-events-none absolute top-2 left-2.5 text-sm text-slate-400">$</span>
                        <input
                          inputMode="decimal"
                          value={l.price}
                          onChange={(e) => setLine(l.key, { price: e.target.value, priceTouched: true })}
                          className={cx(inputCls, "pl-6 text-right tabular-nums", l.byCarton && "pr-8", l.cents === null && "border-red-400")}
                        />
                        {l.byCarton && <span className="pointer-events-none absolute top-2 right-2 text-xs text-slate-400">/{tr("ctn")}</span>}
                      </label>
                      <p className="text-right text-sm font-medium tabular-nums text-slate-900 max-sm:col-start-1 max-sm:text-left">{aud(l.q * (l.cents ?? 0))}</p>
                      <button type="button" aria-label={tr("Remove")} className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                        <Trash2 className="size-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-4">
          <Card>
            <CardHeader title={tr(pickup ? "Pickup" : "Delivery")} />
            <div className="space-y-3 p-4">
              {o?.deliveryLocked && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">{tr(o.deliveryLocked)} {tr("Products and prices can still change: stock follows.")}</p>}
              <fieldset disabled={!!o?.deliveryLocked} className="min-w-0 space-y-3 disabled:opacity-60">
              {(p.pickupAt || pickup) && (
                <div role="radiogroup" aria-label={tr("Delivery or pickup")} className="grid grid-cols-2 gap-2">
                  {[false, true].map((c) => (
                    <button
                      key={String(c)}
                      type="button"
                      role="radio"
                      aria-checked={pickup === c}
                      onClick={() => setDelivery((d) => ({ ...d, pickup: c }))}
                      className={cx("flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm", pickup === c ? "border-blue-500 bg-blue-50 font-medium text-blue-800" : "border-line hover:border-slate-300")}
                    >
                      {c ? <Warehouse className="size-4" /> : <Truck className="size-4" />}
                      {tr(c ? "Pick up" : "Delivery")}
                    </button>
                  ))}
                </div>
              )}
              {pickup && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                  {tr("Collected from {address}. No delivery fee, and it isn't put on a van.", { address: p.pickupAt ?? o?.address ?? "" })}
                </p>
              )}
              <div className="grid grid-cols-3 gap-2">
                <Field label={tr(pickup ? "Pickup day" : "Delivery date")} className={cx("col-span-3 sm:col-span-1 lg:col-span-3", pickup && "sm:col-span-3")}>
                  <input type="date" min={o && o.deliveryDate < p.today ? o.deliveryDate : p.today} value={delivery.deliveryDate} onChange={(e) => setDelivery({ ...delivery, deliveryDate: e.target.value })} className={inputCls} />
                </Field>
                {!pickup && (
                <>
                <Field label={tr("From (optional)")} className="col-span-3 sm:col-span-1 lg:col-span-3 xl:col-span-1 2xl:col-span-1">
                  <input type="time" value={delivery.windowStart} onChange={(e) => setDelivery({ ...delivery, windowStart: e.target.value })} className={inputCls} />
                </Field>
                <Field label={tr("Until (optional)")} className="col-span-3 sm:col-span-1 lg:col-span-3 xl:col-span-1">
                  <input type="time" value={delivery.windowEnd} onChange={(e) => setDelivery({ ...delivery, windowEnd: e.target.value })} className={inputCls} />
                </Field>
                </>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label={tr(pickup ? "Who will collect it" : "Receiver")}>
                  <input value={delivery.recipient} onChange={(e) => setDelivery({ ...delivery, recipient: e.target.value })} className={inputCls} />
                </Field>
                <Field label={tr("Phone")}>
                  <input type="tel" value={delivery.phone} onChange={(e) => setDelivery({ ...delivery, phone: e.target.value })} className={inputCls} />
                </Field>
              </div>
              {!pickup && (
                <Field label={tr("Delivery address")}>
                  <AddressInput value={delivery.address} onChange={(address) => setDelivery((d) => ({ ...d, address }))} inputClassName={inputCls} />
                </Field>
              )}
              </fieldset>
              {!pickup && (
                <Field label={tr("Delivery instructions (optional)")}>
                  <input value={delivery.instructions} onChange={(e) => setDelivery({ ...delivery, instructions: e.target.value })} placeholder={tr("e.g. Back door, before 10am")} className={inputCls} />
                </Field>
              )}
              <Field label={tr("Office note (optional)")} hint={tr("Only staff see this.")}>
                <textarea rows={2} value={delivery.notes} onChange={(e) => setDelivery({ ...delivery, notes: e.target.value })} placeholder={tr("e.g. Ordered by phone with Mei")} className={cx(inputCls, "h-auto py-2")} />
              </Field>
            </div>
          </Card>

          <Card>
            <CardHeader title={tr("Payment & total")} />
            <div className="space-y-3 p-4">
              {p.mode === "new" && customer?.mustPayFirst && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                  {tr("This customer must pay before ordering: the order waits as “Pending payment” (no delivery) until you record the payment.")}
                </p>
              )}
              {p.mode === "new" && (
                <div className="grid grid-cols-2 gap-2">
                  {(customer?.mustPayFirst ? (["bank_transfer"] as const) : (["invoice", "bank_transfer"] as const)).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      aria-pressed={method === m}
                      className={cx("rounded-lg border px-3 py-2 text-sm", method === m ? "border-blue-500 bg-blue-50 font-medium text-blue-800" : "border-line hover:border-slate-300")}
                    >
                      {tr(m === "invoice" ? "On account (invoice)" : "Bank transfer")}
                    </button>
                  ))}
                </div>
              )}
              <dl className="space-y-1.5 text-sm">
                <div className="flex justify-between text-slate-600">
                  <dt>{tr("Subtotal")}</dt>
                  <dd className="tabular-nums">{aud(totals.subtotalCents)}</dd>
                </div>
                {totals.discountCents > 0 && (
                  <div className="flex justify-between gap-3 text-slate-600">
                    <dt>{tr("Promo code {code}", { code: o?.promoCode ?? "" })}</dt>
                    <dd className="tabular-nums">−{aud(totals.discountCents)}</dd>
                  </div>
                )}
                {pickup ? (
                  <div className="flex justify-between text-slate-600">
                    <dt>{tr("Pickup")}</dt>
                    <dd>{tr("Free")}</dd>
                  </div>
                ) : (
                <div className="flex items-center justify-between gap-3 text-slate-600">
                  <dt>
                    {tr("Delivery")}
                    {fee !== null && (
                      <button type="button" className="ml-2 text-xs text-blue-600 hover:underline" onClick={() => setFee(null)}>
                        {tr("Use the shop's fee")}
                      </button>
                    )}
                  </dt>
                  <dd className="relative w-24">
                    <span className="pointer-events-none absolute top-1.5 left-2 text-sm text-slate-400">$</span>
                    <input inputMode="decimal" aria-label={tr("Delivery fee")} value={fee ?? dollars(autoFee)} onChange={(e) => setFee(e.target.value)} className={cx(inputCls, "h-8 pl-5 text-right tabular-nums")} />
                  </dd>
                </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <dt>{tr("GST")}</dt>
                  <dd className="tabular-nums">{aud(totals.gstCents)}</dd>
                </div>
                <div className="flex justify-between border-t border-line pt-2 text-base font-semibold text-slate-900">
                  <dt>{tr("Total")}</dt>
                  <dd className="tabular-nums">{aud(totals.totalCents)}</dd>
                </div>
                {creditAvailable > 0 && (
                  <div className="rounded-lg bg-emerald-50 p-2.5 ring-1 ring-emerald-200">
                    <label className="flex items-center justify-between gap-2 text-sm text-emerald-900">
                      <span className="flex items-center gap-2">
                        <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} /> {tr("Use store credit")}
                      </span>
                      <span className="text-xs">{tr("{amount} available", { amount: aud(creditAvailable) })}</span>
                    </label>
                    {useCredit && (
                      <div className="mt-2 flex items-center justify-between gap-3 text-sm text-emerald-900">
                        <span>{tr("Credit used")}</span>
                        <span className="relative w-28">
                          <span className="pointer-events-none absolute top-1.5 left-2 text-sm text-slate-400">−$</span>
                          <input inputMode="decimal" aria-label={tr("Credit used")} value={creditInput ?? dollars(creditMax)} onChange={(e) => setCreditInput(e.target.value)} onBlur={() => setCreditInput(dollars(creditCents))} className={cx(inputCls, "h-8 pl-6 text-right tabular-nums")} />
                        </span>
                      </div>
                    )}
                    {useCredit && (
                      <p className="mt-1.5 flex justify-between text-xs text-emerald-800">
                        <span>{tr("Credit left after this order")}</span>
                        <span className="tabular-nums">{aud(creditAvailable - creditCents)}</span>
                      </p>
                    )}
                  </div>
                )}
                {creditCents > 0 && (
                  <div className="flex justify-between text-base font-semibold text-slate-900">
                    <dt>{tr("To pay")}</dt>
                    <dd className="tabular-nums">{aud(totals.totalCents - creditCents)}</dd>
                  </div>
                )}
                {settledCents > 0 && (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <dt>{tr("Already paid")}</dt>
                      <dd className="tabular-nums">−{aud(settledCents)}</dd>
                    </div>
                    {settledCents !== totals.totalCents && (
                      <div className="flex justify-between text-base font-semibold text-slate-900">
                        <dt>{tr(settledCents > totals.totalCents ? "To store credit" : "Still to pay")}</dt>
                        <dd className="tabular-nums">{aud(Math.abs(totals.totalCents - settledCents))}</dd>
                      </div>
                    )}
                  </>
                )}
              </dl>
              {settledCents > 0 && settledCents !== totals.totalCents && (
                <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900 ring-1 ring-blue-200">
                  {settledCents > totals.totalCents
                    ? tr("This order now costs less than what was paid. When you save, the difference goes to the customer's store credit.")
                    : tr("This order now costs more than what was paid. When you save, the difference is still to pay: record the payment on the order once it comes in.")}
                </p>
              )}
              {p.mode === "new" && customer?.firstOrderOffer && (
                <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900 ring-1 ring-emerald-200">
                  {totals.subtotalCents >= customer.firstOrderOffer.minCents
                    ? tr("First-order offer: {off} comes off when the order is placed, if it's their first.", { off: aud(customer.firstOrderOffer.offCents) })
                    : tr("First-order offer: {off} off once the goods come to {min} (before GST). {more} to go.", {
                        off: aud(customer.firstOrderOffer.offCents),
                        min: aud(customer.firstOrderOffer.minCents),
                        more: aud(customer.firstOrderOffer.minCents - totals.subtotalCents),
                      })}
                </p>
              )}
              {waitingLines.length > 0 && (
                <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  {tr("{n} product(s) short. The order is saved with those waiting for stock; goods received go to it first.", { n: waitingLines.length })}
                </p>
              )}
              {p.mode === "new" && customer?.email && (
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" checked={emailCustomer} onChange={(e) => setEmailCustomer(e.target.checked)} /> {tr("Email {email} a confirmation", { email: customer.email })}
                </label>
              )}
              <FormError message={error} />
              <button className={btn("primary", "lg", "w-full")} disabled={pending} onClick={submit}>
                <Check className="size-4" /> {pending ? tr("Saving…") : p.mode === "new" ? tr("Place order") : tr("Save changes")}
              </button>
              {/* Not finished: keep it for this customer and carry on another time. */}
              {draftable && (
                <button type="button" className={btn("secondary", "md", "w-full")} disabled={pending || savingDraft || !customerId} onClick={saveDraft}>
                  <Save className="size-4" /> {savingDraft ? tr("Saving…") : tr("Save as draft")}
                </button>
              )}
              {draftNote && <p className="text-center text-xs text-emerald-700">{draftNote}</p>}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export function CustomerPicker({ customers, onPick, drafted }: { customers: FormCustomer[]; onPick: (c: FormCustomer) => void; drafted?: Record<string, unknown> }) {
  const tr = useT();
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (s ? customers.filter((c) => [c.code, c.name, c.phone, c.email].some((v) => v?.toLowerCase().includes(s))) : customers).slice(0, 8);
  }, [customers, q]);
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search customers by code, name, phone or email")} className={cx(inputCls, "pl-9")} />
      </div>
      <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
        {shown.length === 0 && <li className="px-3 py-2.5 text-sm text-slate-500">{tr("No customers match. Add them on the Customers page first.")}</li>}
        {shown.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-slate-50">
              <UserRound className="size-4 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">
                  {c.name} <span className="font-mono text-xs font-normal text-slate-400">{c.code}</span>
                  {!!drafted?.[c.id] && <Badge tone="violet" className="ml-1.5">{tr("Draft")}</Badge>}
                </span>
                <span className="block truncate text-xs text-slate-500">{[c.phone, c.address].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProductPicker({ products, onPick }: { products: FormProduct[]; onPick: (p: FormProduct) => void }) {
  const tr = useT();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  // Every word counts, in any order; whole words first ("50ml" before "1050ml", "pac" before "pack").
  const shown = useMemo(() => matchProducts(products, q, 30), [products, q]);
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
      <input
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && shown[0]) {
            e.preventDefault();
            onPick(shown[0]);
            setQ("");
          }
        }}
        placeholder={tr("Add a product: type its name or SKU")}
        className={cx(inputCls, "pl-9")}
      />
      {open && shown.length > 0 && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-white shadow-lg">
          {shown.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(p);
                  setQ("");
                }}
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-slate-50"
              >
                <span className="min-w-0 flex-1">
                  <span title={p.name} className="line-clamp-2 block text-sm font-medium break-words text-slate-900">{p.name}</span>
                  <span className="block truncate text-xs text-slate-500">
                    {p.sku} · {p.packSize || p.unit} · {aud(p.priceCents)}
                  </span>
                </span>
                <span className={cx("shrink-0 text-xs font-medium tabular-nums", p.stock <= 0 ? "text-red-600" : "text-slate-500")}>
                  {p.stock <= 0 ? tr("Out of stock") : tr("{n} in stock", { n: p.stock })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
