"use client";

import { ArrowRight, CircleCheck, ShoppingBag, TriangleAlert, Truck, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { type CartSnapshot, cartSnapshot } from "@/app/actions/shop";
import { Drawer } from "@/components/drawer";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { BarFill, cx } from "@/components/ui";
import { aud } from "@/lib/money";
import { CartLineRow, CartQty } from "./cart/cart-line";
import { RollingAmount } from "./cart-badge";
import { NO_SIGNAL } from "./no-signal";
import { ProductImage } from "./shop-ui";

/** Opens the cart panel from anywhere on the page (the header's cart, the phone's cart bar). */
export function openCart() {
  window.dispatchEvent(new Event("cart:open"));
}

/**
 * The cart, sliding in from the right over the page the customer is on: change quantities, take
 * things out, see the total and how far from free delivery, then check out, or close it and carry
 * on shopping exactly where they were. The cart page (/cart) is still there for links to it.
 */
export function CartDrawer({ shop }: { shop?: string }) {
  const tr = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setCart(await cartSnapshot());
      setFailed(false);
    } catch {
      // No signal: what was there stays; with nothing to show, it says so.
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const on = () => {
      setOpen(true);
      void load();
    };
    window.addEventListener("cart:open", on);
    return () => window.removeEventListener("cart:open", on);
  }, [load]);

  // Following a link out of the panel (a product, Checkout) closes it.
  const [path, setPath] = useState(pathname);
  if (path !== pathname) {
    setPath(pathname);
    setOpen(false);
  }

  const close = useCallback(() => setOpen(false), []);
  const items = cart?.lines.reduce((t, l) => t + l.qty, 0) ?? 0;
  const gap = cart && cart.freeOverCents > 0 ? Math.max(0, cart.freeOverCents - cart.subtotalCents) : 0;
  const blocked = !cart || !cart.priced || cart.held || cart.belowMinimum || cart.lines.some((l) => l.issue);
  // How far from the shop's minimum order (ex GST); while short, that's shown instead of free delivery.
  const minGap = cart && cart.priced && cart.belowMinimum ? cart.minOrderCents - cart.subtotalCents : 0;
  const onlyShort = minGap > 0 && !cart?.lines.some((l) => l.issue);

  return (
    <Drawer open={open} onClose={close} side="right" label={tr("Your cart")} className={cx("w-[min(26rem,92vw)] overflow-hidden bg-cream text-leaf-950", open && "shadow-[-24px_0_48px_-24px_rgb(11_42_28/0.35)]")}>
      <div className="flex shrink-0 items-center justify-between border-b border-leaf-950/10 px-5 py-4">
        <h2 className="font-display text-lg font-semibold tracking-tight">
          {tr("Your cart")}
          {items > 0 && <span className="ml-2 text-sm font-normal text-leaf-900/50 tabular-nums">{items}</span>}
          {shop && <span className="block truncate text-xs font-normal text-leaf-900/60">{shop}</span>}
        </h2>
        <button type="button" onClick={close} aria-label={tr("Close")} className="-mr-2 grid size-10 place-items-center rounded-full text-leaf-900/70 transition-colors hover:bg-leaf-950/5 hover:text-leaf-950">
          <X className="size-5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!cart && loading ? (
          <ul className="divide-y divide-leaf-950/8 px-5" aria-busy>
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex gap-4 py-5">
                <span className="size-16 shrink-0 animate-pulse rounded-lg bg-leaf-950/8" />
                <span className="flex-1 space-y-2 pt-1">
                  <span className="block h-3.5 w-3/4 animate-pulse rounded bg-leaf-950/8" />
                  <span className="block h-3 w-1/2 animate-pulse rounded bg-leaf-950/8" />
                </span>
              </li>
            ))}
          </ul>
        ) : !cart && failed ? (
          <div className="flex h-full flex-col items-center justify-center px-8 py-16 text-center">
            <p className="text-sm text-leaf-900/70">{tr(NO_SIGNAL)}</p>
            <button type="button" onClick={() => void load()} className="mt-4 h-11 rounded-md bg-white px-5 text-sm font-semibold ring-1 ring-leaf-950/20 ring-inset">
              {tr("Try again")}
            </button>
          </div>
        ) : !cart || cart.lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-8 py-16 text-center">
            <ShoppingBag className="size-9 text-leaf-900/25" strokeWidth={1.5} />
            <p className="mt-4 font-semibold">{tr("Your cart is empty")}</p>
            <Link href="/products" className="mt-4 text-sm font-semibold text-leaf-800 underline underline-offset-4 decoration-leaf-800/30 hover:decoration-leaf-800">
              {tr("Browse products")}
            </Link>
          </div>
        ) : (
          // No dimming while it reloads after a change: the line already shows the new amount.
          <ul className="divide-y divide-leaf-950/8 px-5">
            {cart.lines.map((l) => (
              <CartLineRow as="li" key={l.id} innerClassName="flex gap-4 py-5">
                <Link href={`/products/${encodeURIComponent(l.sku)}`} className="shrink-0 overflow-hidden rounded-lg">
                  <ProductImage p={{ ...l, imageAt: new Date(l.imageAt) }} sizes="64px" className="size-16" />
                </Link>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <Link href={`/products/${encodeURIComponent(l.sku)}`} className="line-clamp-2 text-sm leading-snug font-medium hover:underline">
                      {l.name}
                    </Link>
                    <p className="shrink-0 text-sm font-semibold tabular-nums">{cart.priced ? aud(l.lineCents) : ""}</p>
                  </div>
                  <p className="mt-0.5 text-xs text-leaf-900/50">
                    {l.priceCents !== null && `${aud(l.byCarton && l.cartonPriceCents !== null ? l.cartonPriceCents : l.priceCents)} / ${tr(l.byCarton ? "carton" : l.unit)}`}
                    {l.byCarton && l.per && ` · ${l.units} ${tr(l.unit)}`}
                  </p>
                  {l.issue && (
                    <p className="mt-1 flex items-center gap-1 text-xs font-medium text-red-700">
                      <TriangleAlert className="size-3.5 shrink-0" /> {tr(l.issue)}
                    </p>
                  )}
                  <div className="mt-2.5">
                    <CartQty productId={l.id} qty={l.qty} minQty={l.minQty} unit={l.unit} per={l.per} byCarton={l.byCarton} onChanged={load} />
                  </div>
                </div>
              </CartLineRow>
            ))}
          </ul>
        )}
      </div>

      {cart && cart.lines.length > 0 && (
        <div className="shrink-0 border-t border-leaf-950/10 bg-cream px-5 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {/* Right above the total and Checkout, where the eye is when deciding: how far from the
              minimum order, or from free delivery. */}
          {cart.priced && minGap > 0 ? (
            <Goal pct={(cart.subtotalCents / cart.minOrderCents) * 100}>
              <span>{bold(tr("Add {more} more to reach the {min} minimum order", { more: MARK, min: aud(cart.minOrderCents) }), aud(minGap))}</span>
            </Goal>
          ) : cart.priced && cart.freeOverCents > 0 ? (
            gap > 0 ? (
              <Goal pct={(cart.subtotalCents / cart.freeOverCents) * 100} note={cart.pickup ? tr("Or collect it from our warehouse for free.") : undefined}>
                <span>{bold(tr("Add {more} more for free delivery", { more: MARK }), aud(gap))}</span>
              </Goal>
            ) : (
              <p className="mb-4 flex items-center gap-2 rounded-lg bg-leaf-50 px-3.5 py-3 text-sm font-medium text-leaf-800">
                <CircleCheck className="size-4 shrink-0 animate-pop" /> {tr("Your order has free delivery")}
              </p>
            )
          ) : null}
          {cart.priced ? (
            <>
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-leaf-900/70">{tr("Total incl. GST")}</span>
                <RollingAmount cents={cart.totalCents} className="font-display text-xl font-semibold" />
              </div>
              <p className="mt-1 text-xs text-leaf-900/50">
                {tr("Subtotal")} {aud(cart.subtotalCents)} · {tr("Delivery")} {cart.deliveryFeeCents ? aud(cart.deliveryFeeCents) : tr("Free")} · {tr("GST")} {aud(cart.gstCents)}
              </p>
              {cart.minOrderCents > 0 && (
                <p className={cx("mt-1 text-xs", minGap > 0 ? "font-medium text-red-700" : "text-leaf-900/50")}>
                  {tr("Minimum order {amount} before GST", { amount: aud(cart.minOrderCents) })}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-leaf-900/70">{tr("Waiting for account approval")}</p>
          )}
          {blocked ? (
            <Link href="/cart" className="mt-4 flex h-12 w-full items-center justify-center rounded-md bg-leaf-950/8 text-sm font-semibold text-leaf-900/70">
              {cart.held ? tr("Account on hold") : onlyShort ? tr("Add {more} more to check out", { more: aud(minGap) }) : tr("Review your cart")}
            </Link>
          ) : (
            <Link href="/checkout" className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-md bg-tomato text-base font-semibold text-white transition-colors hover:bg-tomato-dark">
              {tr("Checkout")} <ArrowRight className="size-4" />
            </Link>
          )}
          <button type="button" onClick={close} className="mt-2 h-10 w-full text-sm font-medium text-leaf-900/70 transition-colors hover:text-leaf-950">
            {tr("Continue shopping")}
          </button>
        </div>
      )}
    </Drawer>
  );
}

/** Stands in for the amount in a translated sentence, so the amount can be set in bold wherever the language puts it. */
const MARK = "\u0000";
function bold(sentence: string, amount: string) {
  const [before, after = ""] = sentence.split(MARK);
  return (
    <>
      {before}
      <strong className="font-semibold text-leaf-950 tabular-nums">{amount}</strong>
      {after}
    </>
  );
}

/** A spend target right above the total: what's left to add, a bar that fills, and a line under it. */
function Goal({ pct, note, children }: { pct: number; note?: string; children: React.ReactNode }) {
  return (
    <div className="mb-4 rounded-lg bg-white px-3.5 py-3 ring-1 ring-leaf-950/8">
      <p className="flex items-center gap-2 text-sm text-leaf-900/80">
        <Truck className="size-4 shrink-0 text-leaf-700" />
        {children}
      </p>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-leaf-950/8">
        <BarFill pct={pct} className="bg-leaf-700 duration-700" />
      </div>
      {note && <p className="mt-2 text-xs text-leaf-900/55">{note}</p>}
    </div>
  );
}

/** The header's cart: opens the panel (a plain link to /cart until the page's script has loaded). */
export function CartButton({ className, label, target = "header", children }: { className: string; label: string; target?: "header" | "bar"; children: React.ReactNode }) {
  return (
    <Link
      href="/cart"
      data-cart-target={target}
      aria-label={label}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openCart();
      }}
    >
      {children}
    </Link>
  );
}
