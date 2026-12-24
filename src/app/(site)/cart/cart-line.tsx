"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import { createContext, use, useOptimistic, useState, useTransition } from "react";
import { setCartQty } from "@/app/actions/shop";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { cx } from "@/components/ui";
import { useT } from "@/components/i18n";
import { NO_SIGNAL } from "../no-signal";
import { SellBy } from "../sell-by";

/** Lets a line's Remove button fold the whole line away at once (called inside its save). */
const Folding = createContext<((gone: boolean) => void) | null>(null);

/**
 * One line of the cart (page or panel). Taking it out folds it away straight away, rather than
 * leaving it there until the cart has been saved and reloaded.
 */
export function CartLineRow({ as: Tag = "div", className, innerClassName, children }: { as?: "div" | "li"; className?: string; innerClassName?: string; children: React.ReactNode }) {
  // Optimistic: folded while the removal is being saved; it comes back by itself if that fails.
  const [gone, setGone] = useOptimistic(false);
  return (
    <Folding value={setGone}>
      <Tag
        aria-hidden={gone || undefined}
        className={cx("grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]", gone ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]", className)}
      >
        <div className="min-h-0 overflow-hidden">
          <div className={innerClassName}>{children}</div>
        </div>
      </Tag>
    </Folding>
  );
}

/**
 * Quantity on a cart line: whole cartons when `byCarton`, otherwise units. Products with a carton
 * size can switch between the two, keeping about the same amount of goods.
 *
 * The new number shows at once and is saved behind it, so taps don't wait on the server (and
 * nothing flickers to a spinner); if saving fails, it goes back to what's saved.
 */
export function CartQty({
  productId,
  qty,
  minQty,
  unit,
  per,
  byCarton,
  onChanged,
}: {
  productId: string;
  qty: number;
  minQty: number;
  unit: string;
  per: number | null;
  byCarton: boolean;
  /** After the change is saved (the cart panel reloads its lines). Awaited, so the new number stays up until the reloaded line has it. */
  onChanged?: () => void | Promise<void>;
}) {
  const tr = useT();
  const fold = use(Folding);
  const [, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [shown, show] = useOptimistic({ qty, byCarton });
  const set = (n: number, carton = shown.byCarton) =>
    start(async () => {
      show({ qty: n, byCarton: carton });
      if (n === 0) fold?.(true);
      try {
        const r = await setCartQty(productId, n, carton);
        // Refused (the account was switched off, say): said, and the line goes back.
        if (!r.ok) return setToast({ id: Date.now(), text: r.error, tone: "warn" });
        await onChanged?.();
      } catch {
        // No signal: the line goes back to what's saved.
        setToast({ id: Date.now(), text: NO_SIGNAL, tone: "warn" });
      }
    });
  const least = shown.byCarton ? 1 : minQty;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {per && (
        <SellBy
          unit={unit}
          per={per}
          byCarton={shown.byCarton}
          onChange={(c) => {
            if (c === shown.byCarton) return;
            set(c ? Math.max(1, Math.round(shown.qty / per)) : Math.max(minQty, shown.qty * per), c);
          }}
        />
      )}
      <div className="flex h-9 items-center rounded-md border border-leaf-950/15 bg-white max-sm:h-10">
        <button type="button" aria-label={tr("Less")} disabled={shown.qty <= least} onClick={() => set(shown.qty - 1)} className="grid h-full w-9 place-items-center rounded-md transition-[background-color,scale] max-sm:w-10 active:scale-90 active:bg-leaf-950/8 disabled:opacity-30">
          <Minus className="size-3.5" />
        </button>
        <span key={shown.qty} className="w-8 animate-tick text-center text-sm font-semibold tabular-nums">
          {shown.qty}
        </span>
        <button type="button" aria-label={tr("More")} onClick={() => set(shown.qty + 1)} className="grid h-full w-9 place-items-center rounded-md transition-[background-color,scale] max-sm:w-10 active:scale-90 active:bg-leaf-950/8">
          <Plus className="size-3.5" />
        </button>
      </div>
      <button type="button" aria-label={tr("Remove")} onClick={() => set(0)} className="grid size-9 place-items-center rounded-md text-leaf-900/40 max-sm:size-10 hover:bg-red-50 hover:text-red-600">
        <Trash2 className="size-4" />
      </button>
      <Toast float toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}
