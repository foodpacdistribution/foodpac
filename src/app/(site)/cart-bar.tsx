"use client";

import { usePathname } from "next/navigation";
import { useRef } from "react";
import { useBottomBar } from "@/components/bottom-bar";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { BarFill, cx } from "@/components/ui";
import { aud } from "@/lib/money";
import { RollingAmount, useCartCount } from "./cart-badge";
import { openCart } from "./cart-drawer";

/** Pages with their own bar at the bottom (or that are the cart already). */
const OWN_BAR = /^\/(cart|checkout|products\/)/;

/**
 * Phones: once something is in the cart, a plain strip along the bottom (like the product page's
 * buy bar) with the total, how far from free delivery, and Checkout. The count moves the moment a
 * button is tapped; the total rolls to the new amount.
 */
export function CartBar({ count, totalCents, minGapCents, freeGapCents, freeOverCents }: { count: number; totalCents: number; minGapCents: number; freeGapCents: number; freeOverCents: number }) {
  const tr = useT();
  const pathname = usePathname();
  const { shown, pending } = useCartCount(count);
  const bar = useRef<HTMLDivElement>(null);
  const show = shown > 0 && !OWN_BAR.test(pathname);
  const spent = freeOverCents > 0 ? Math.min(100, Math.round(((freeOverCents - freeGapCents) / freeOverCents) * 100)) : 100;

  // The back-to-top button sits above the bar.
  useBottomBar(bar, show);

  return (
    <>
      {/* Room under the footer so the bar never covers its last lines. */}
      {show && <div aria-hidden className="h-[4.5rem] bg-leaf-950 lg:hidden" />}
      <div
        ref={bar}
        inert={!show}
        className={cx(
          // Hidden (not just moved off-screen) once it has slid away, so an empty bar never shows.
          "cart-bar fixed inset-x-0 bottom-0 z-30 border-t border-leaf-950/15 bg-cream pb-[env(safe-area-inset-bottom)] transition-[translate,visibility] duration-300 ease-out lg:hidden",
          show ? "visible translate-y-0" : "invisible translate-y-full",
        )}
      >
        {freeOverCents > 0 && (
          // How close the order is to free delivery: a thin rule along the top edge.
          <div className="h-[3px] overflow-hidden bg-leaf-950/8">
            <BarFill pct={spent} className="bg-leaf-700 duration-700" />
          </div>
        )}
        <div className="flex items-center gap-4 px-4 py-2.5">
          <Link
            href="/cart"
            data-cart-target="bar"
            className="min-w-0 flex-1 leading-tight"
            aria-label={tr("View cart")}
            onClick={(e) => {
              // The cart slides in over the page instead of leaving it.
              e.preventDefault();
              openCart();
            }}
          >
            <span className={cx("block font-display text-lg font-semibold text-leaf-950 transition-opacity", pending !== 0 && "opacity-50")}>
              {totalCents > 0 ? <RollingAmount cents={totalCents} /> : tr(shown === 1 ? "1 item in your cart" : "{n} items in your cart", { n: shown })}
            </span>
            <span className="block truncate text-xs text-leaf-900/60">
              {/* Short enough for a phone's width beside Checkout; the cart itself says it in full. */}
              {tr(shown === 1 ? "{n} item" : "{n} items", { n: shown })}
              {minGapCents > 0
                ? ` · ${tr("{more} to minimum order", { more: aud(minGapCents) })}`
                : freeGapCents > 0
                  ? ` · ${tr("{more} to free delivery", { more: aud(freeGapCents) })}`
                  : freeOverCents > 0
                    ? ` · ${tr("Free delivery")}`
                    : ""}
            </span>
          </Link>
          <Link
            href={minGapCents > 0 ? "/cart" : "/checkout"}
            onClick={(e) => {
              if (minGapCents <= 0) return;
              // Under the minimum order, checkout would only send them back: the cart opens instead.
              e.preventDefault();
              openCart();
            }}
            className="inline-flex h-11 shrink-0 items-center rounded-md bg-tomato px-5 text-sm font-semibold text-white transition-[background-color,scale] hover:bg-tomato-dark active:scale-95">
            {tr("Checkout")}
          </Link>
        </div>
      </div>
    </>
  );
}
