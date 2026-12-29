"use client";

import { Clock, Minus, Package, Pencil, Plus, Search, Trash2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { type AddableProduct, changeOrder, productsToAdd } from "@/app/actions/shop";
import { NO_SIGNAL } from "@/app/(site)/no-signal";
import { SellBy } from "@/app/(site)/sell-by";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { Pack, useT } from "@/components/i18n";
import { cx, Spinner } from "@/components/ui";
import { aud } from "@/lib/money";
import { timeLeft } from "@/lib/order-changes";
import { orderTotals, promoDiscount } from "@/lib/order-totals";
import { formatCartons } from "@/lib/stock-units";

/**
 * A line as the editor holds it. `qty` is cartons when `byCarton`, otherwise units. `was` is the
 * line as ordered (null for a product added now). `unitCents`/`cartonCents`: the customer's price
 * today, null when it can't be bought that way (or the product is no longer sold).
 */
export type EditLine = {
  productId: string;
  name: string;
  sku: string;
  packSize: string;
  unit: string;
  minQty: number;
  stock: number;
  gst: boolean;
  per: number | null;
  image: string | null;
  qty: number;
  byCarton: boolean;
  was: { qty: number; byCarton: boolean; priceCents: number } | null;
  unitCents: number | null;
  cartonCents: number | null;
};

/** What a promotion code used on the order takes off: a percentage of the goods, or an amount. */
type Discount = { percentBp: number | null; amountCents: number | null };
type Fee = { feeCents: number; freeOverCents: number; setByHand: number | null };

const priceOf = (l: EditLine) => (l.was && l.was.byCarton === l.byCarton ? l.was.priceCents : l.byCarton ? l.cartonCents : l.unitCents);
const unitsOf = (l: { qty: number; byCarton: boolean; per: number | null }) => (l.byCarton && l.per ? l.qty * l.per : l.qty);

/** Total as the server works it out (order-totals): GST on taxable lines and on delivery. */
function estimate(lines: EditLine[], fee: Fee, discount: Discount) {
  const live = lines.filter((l) => l.qty > 0);
  const sub = live.reduce((t, l) => t + l.qty * (priceOf(l) ?? 0), 0);
  const deliveryCents = fee.setByHand ?? (sub === 0 || (fee.freeOverCents > 0 && sub >= fee.freeOverCents) ? 0 : fee.feeCents);
  const totals = orderTotals(
    live.map((l) => ({ qty: l.qty, unitPriceCents: priceOf(l) ?? 0, gst: l.gst })),
    deliveryCents,
    promoDiscount(discount, sub),
  );
  return { sub, deliveryCents, total: totals.totalCents };
}

/**
 * On the customer's order page: until midnight on the day it was placed (and while it's unpaid and
 * not being packed) they can change it here: more or less of something, take it off, or add
 * products. The read-only lines (`children`) are swapped for the editor while changing.
 */
export function OrderEditor({
  orderId,
  seen,
  deadline,
  serverNow,
  lines: start,
  fee,
  discount,
  totalCents,
  minOrderCents,
  children,
}: {
  orderId: string;
  seen: string;
  /** ISO time the order stops being changeable (midnight at the end of the day it was placed). */
  deadline: string;
  /** When the page was made, so the first render says the same time left as the server did. */
  serverNow: string;
  lines: EditLine[];
  fee: Fee;
  discount: Discount;
  totalCents: number;
  minOrderCents: number;
  children: React.ReactNode;
}) {
  const tr = useT();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [saving, startSaving] = useTransition();
  const until = useMemo(() => new Date(deadline), [deadline]);
  const [now, setNow] = useState(() => new Date(serverNow));

  // The clock on the banner, and the moment it runs out.
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  const dirty = lines.some((l) => (l.was ? l.qty !== l.was.qty || l.byCarton !== l.was.byCarton : l.qty > 0));
  useEffect(() => {
    if (!editing || !dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editing, dirty]);

  const left = timeLeft(until, now);
  if (!left && !editing) return <>{children}</>;
  const est = estimate(lines, fee, discount);
  const diff = est.total - totalCents;
  const empty = !lines.some((l) => l.qty > 0);
  const underMinimum = est.sub < minOrderCents && est.sub < estimate(start, fee, discount).sub;

  const put = (productId: string, next: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.productId === productId ? { ...l, ...next } : l)));
  const add = (p: AddableProduct) => {
    setError(null);
    const there = lines.find((l) => l.productId === p.id);
    if (there) return put(p.id, { qty: there.qty > 0 ? there.qty + 1 : there.was ? there.was.qty : Math.max(1, p.minQty) });
    setLines((ls) => [
      ...ls,
      { productId: p.id, name: p.name, sku: p.sku, packSize: p.packSize, unit: p.unit, minQty: p.minQty, stock: p.stock, gst: p.gst, per: p.cartonPriceCents !== null ? p.per : null, image: p.image, qty: Math.max(1, p.minQty), byCarton: false, was: null, unitCents: p.priceCents, cartonCents: p.cartonPriceCents },
    ]);
  };
  const save = () =>
    startSaving(async () => {
      setError(null);
      const r = await changeOrder(
        orderId,
        lines.filter((l) => l.qty > 0).map((l) => ({ productId: l.productId, qty: l.qty, byCarton: l.byCarton })),
        seen,
      ).catch(() => ({ ok: false as const, error: NO_SIGNAL }));
      if (!r.ok) return setError(r.error);
      setEditing(false);
      setToast({ id: Date.now(), text: r.message ?? "Done", tone: "ok" });
      router.refresh();
    });

  if (!editing)
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200/70">
          <Clock className="size-5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-amber-950">{tr("You can still change this order")}</p>
            <p className="text-amber-900/75">{tr("Add, remove or change products until midnight tonight · {left} left", { left: left ?? "" })}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setLines(start);
              setError(null);
              setEditing(true);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-leaf-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-leaf-800"
          >
            <Pencil className="size-4" /> {tr("Change order")}
          </button>
        </div>
        {children}
        <Toast toast={toast} onDone={() => setToast(null)} />
      </div>
    );

  return (
    <section className="overflow-hidden rounded-2xl bg-white ring-2 ring-leaf-600/40">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-leaf-950/8 bg-leaf-50/70 px-4 py-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Pencil className="size-4 text-leaf-700" /> {tr("Changing this order")}
        </h2>
        <p className={cx("text-xs", left ? "text-leaf-900/60" : "font-semibold text-red-700")}>
          {left ? tr("Until midnight · {left} left", { left }) : tr("It's past midnight: this order can't be changed any more.")}
        </p>
      </header>

      <ul>
        {lines.map((l) => (
          <LineRow
            key={l.productId}
            line={l}
            onChange={(next) => {
              setError(null);
              put(l.productId, next);
            }}
          />
        ))}
      </ul>

      <AddProducts onAdd={add} onOrder={new Set(lines.filter((l) => l.qty > 0).map((l) => l.productId))} />

      <footer className="sticky bottom-0 z-10 border-t border-leaf-950/10 bg-white px-4 py-3">
        {(error || empty || underMinimum) && (
          <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error ? tr(error) : empty ? tr("An order needs at least one product. To take everything off, cancel the order instead.") : tr("The minimum order is {amount} before GST.", { amount: aud(minOrderCents) })}
            {error?.startsWith("This order has just been changed") && (
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  router.refresh();
                }}
                className="ml-2 font-semibold underline"
              >
                {tr("Reload")}
              </button>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <p className="text-leaf-900/60">{tr("New total incl. GST")}</p>
            <p className="flex items-baseline gap-2">
              <span key={est.total} className="animate-tick font-display text-lg font-semibold tabular-nums">
                {aud(est.total)}
              </span>
              {diff !== 0 && <span className={cx("text-xs font-semibold tabular-nums", diff > 0 ? "text-amber-700" : "text-emerald-700")}>{diff > 0 ? `+${aud(diff)}` : `−${aud(-diff)}`}</span>}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setLines(start);
                setError(null);
              }}
              className="h-11 rounded-md px-4 text-sm font-semibold ring-1 ring-leaf-950/20 ring-inset disabled:opacity-50"
            >
              {tr("Discard")}
            </button>
            <button
              type="button"
              disabled={saving || !dirty || empty || underMinimum || !left}
              onClick={save}
              className="flex h-11 items-center gap-2 rounded-md bg-leaf-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-leaf-800 disabled:opacity-50"
            >
              {saving && <Spinner className="size-4" />} {tr("Save changes")}
            </button>
          </div>
        </div>
      </footer>
    </section>
  );
}

function LineRow({ line: l, onChange }: { line: EditLine; onChange: (next: Partial<EditLine>) => void }) {
  const tr = useT();
  const price = priceOf(l);
  const gone = l.qty === 0;
  const least = l.byCarton ? 1 : Math.max(1, l.minQty);
  // What can still be added from the shelf, on top of what this order already holds.
  const extra = unitsOf(l) - (l.was ? unitsOf({ ...l.was, per: l.per }) : 0);
  const short = extra > 0 && extra > l.stock;
  const changed = l.was && !gone && (l.qty !== l.was.qty || l.byCarton !== l.was.byCarton);
  const canSwitch = l.per !== null && l.unitCents !== null && l.cartonCents !== null;
  return (
    <li className={cx("flex flex-wrap items-center gap-3 border-t border-leaf-950/6 px-4 py-3 first:border-t-0 sm:flex-nowrap", gone && "bg-leaf-950/[0.02]")}>
      <div className={cx("flex min-w-0 flex-1 items-center gap-3", gone && "opacity-45")}>
        <Thumb src={l.image} />
        <div className="min-w-0">
          <p className={cx("truncate font-medium", gone && "line-through")}>
            {l.name}
            {!l.was && !gone && <span className="ml-2 rounded-full bg-leaf-100 px-1.5 py-0.5 align-middle text-[10px] font-semibold uppercase tracking-wide text-leaf-800">{tr("New")}</span>}
          </p>
          <p className="truncate text-xs text-leaf-900/50">
            {l.sku}
            {l.packSize && " · "}
            {l.packSize && <Pack>{l.packSize}</Pack>}
            {price !== null && ` · ${aud(price)}${l.byCarton ? ` / ${tr("carton")}` : ""}`}
          </p>
          {changed && <p className="text-xs text-amber-700">{tr("Was {n}", { n: `${l.was!.qty} ${l.was!.byCarton ? tr("carton") : tr(l.unit)}` })}</p>}
          {short && <p className="text-xs font-medium text-red-700">{l.stock <= 0 ? tr("Out of stock") : tr("Only {n} more in stock", { n: l.byCarton && l.per ? formatCartons(l.stock, l.per) : l.stock })}</p>}
        </div>
      </div>
      {gone ? (
        l.was && (
          <button type="button" onClick={() => onChange({ qty: l.was!.qty, byCarton: l.was!.byCarton })} className="inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-semibold text-leaf-800 ring-1 ring-leaf-950/15 ring-inset hover:bg-leaf-50">
            <Undo2 className="size-4" /> {tr("Undo")}
          </button>
        )
      ) : (
        <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
          {canSwitch && (
            <SellBy
              unit={l.unit}
              per={l.per!}
              byCarton={l.byCarton}
              onChange={(c) => c !== l.byCarton && onChange({ byCarton: c, qty: c ? Math.max(1, Math.round(l.qty / l.per!)) : Math.max(l.minQty, l.qty * l.per!) })}
            />
          )}
          <div className="flex h-9 items-center rounded-md border border-leaf-950/15 bg-white">
            <button type="button" aria-label={tr("Less")} disabled={l.qty <= least} onClick={() => onChange({ qty: l.qty - 1 })} className="grid size-9 place-items-center rounded-md transition-[background-color,scale] active:scale-90 active:bg-leaf-950/8 disabled:opacity-30">
              <Minus className="size-3.5" />
            </button>
            <input
              aria-label={tr("Quantity")}
              inputMode="numeric"
              value={l.qty}
              onChange={(e) => {
                const n = Math.min(9999, Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0)));
                onChange({ qty: n });
              }}
              onBlur={() => l.qty > 0 && l.qty < least && onChange({ qty: least })}
              className="h-9 w-12 bg-transparent text-center text-sm font-semibold tabular-nums outline-none"
            />
            <button type="button" aria-label={tr("More")} onClick={() => onChange({ qty: Math.min(9999, l.qty + 1) })} className="grid size-9 place-items-center rounded-md transition-[background-color,scale] active:scale-90 active:bg-leaf-950/8">
              <Plus className="size-3.5" />
            </button>
          </div>
          <span className="w-20 text-right text-sm font-medium tabular-nums">{price !== null ? aud(l.qty * price) : "—"}</span>
          <button type="button" aria-label={tr("Remove")} onClick={() => onChange({ qty: 0 })} className="grid size-9 place-items-center rounded-md text-leaf-900/40 hover:bg-red-50 hover:text-red-600">
            <Trash2 className="size-4" />
          </button>
        </div>
      )}
    </li>
  );
}

function Thumb({ src }: { src: string | null }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- same small versioned photo the shop uses; image optimisation is off (see next.config)
    <img src={src} alt="" loading="lazy" className="size-11 shrink-0 rounded-lg bg-leaf-50 object-cover ring-1 ring-leaf-950/8" />
  ) : (
    <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-leaf-50 text-leaf-700/50 ring-1 ring-leaf-950/8">
      <Package className="size-5" />
    </span>
  );
}

/** Search the shop (or, before typing, their usual products) and add to the order with one tap. */
function AddProducts({ onAdd, onOrder }: { onAdd: (p: AddableProduct) => void; onOrder: Set<string> }) {
  const tr = useT();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<AddableProduct[] | null>(null);
  const [looking, setLooking] = useState(false);

  useEffect(() => {
    const words = q.trim();
    if (words.length === 1) return;
    let live = true;
    const t = setTimeout(
      async () => {
        setLooking(true);
        const r = await productsToAdd(words).catch(() => null);
        if (!live) return;
        setLooking(false);
        setFound(r?.ok ? (r.data ?? []) : []);
      },
      words ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="border-t border-leaf-950/10 bg-[#faf8f3] px-4 py-4">
      <p className="mb-2 text-sm font-semibold">{tr("Add products")}</p>
      <label className="flex h-11 items-center gap-2 rounded-md border border-leaf-950/15 bg-white px-3 focus-within:border-leaf-600">
        <Search className="size-4 text-leaf-900/40" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search by name or code")} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        {looking && <Spinner className="size-4" />}
      </label>
      {!q.trim() && found && found.length > 0 && <p className="mt-3 text-xs font-medium text-leaf-900/50">{tr("You often order")}</p>}
      {found && found.length === 0 && q.trim().length >= 2 && !looking && <p className="mt-3 text-sm text-leaf-900/60">{tr("No products found")}</p>}
      {found && found.length > 0 && (
        <ul className="mt-2 divide-y divide-leaf-950/6 overflow-hidden rounded-xl bg-white ring-1 ring-leaf-950/8">
          {found.map((p) => {
            const there = onOrder.has(p.id);
            const out = p.stock <= 0;
            return (
              <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                <Thumb src={p.image} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  <p className="truncate text-xs text-leaf-900/50">
                    {p.sku}
                    {p.packSize && " · "}
                    {p.packSize && <Pack>{p.packSize}</Pack>} · {aud(p.priceCents)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={out}
                  onClick={() => onAdd(p)}
                  className={cx(
                    "inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-3 text-sm font-semibold transition-[background-color,scale] active:scale-95 disabled:opacity-40",
                    there ? "bg-leaf-100 text-leaf-900" : "bg-leaf-700 text-white hover:bg-leaf-800",
                  )}
                >
                  {out ? tr("Out of stock") : there ? <>{tr("On order")} +1</> : <><Plus className="size-4" /> {tr("Add")}</>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
