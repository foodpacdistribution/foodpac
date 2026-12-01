"use client";

import { ShoppingCart } from "lucide-react";
import { createContext, use } from "react";
import { useT } from "@/components/i18n";
import { CartBadge } from "./cart-badge";
import { CartButton } from "./cart-drawer";

const Count = createContext(0);

/** What's in the cart (the layout's count), for the product page's bar. */
export function CartCount({ count, children }: { count: number; children: React.ReactNode }) {
  return <Count value={count}>{children}</Count>;
}

/** The cart in the product page's bottom bar: the header's has scrolled away by then, and this is where the dot flies to. */
export function BarCart() {
  const tr = useT();
  const count = use(Count);
  return (
    <CartButton target="bar" label={tr("View cart")} className="relative grid size-11 shrink-0 place-items-center rounded-md bg-white ring-1 ring-leaf-950/12 ring-inset transition-[scale] active:scale-90">
      <ShoppingCart className="size-[18px]" />
      <CartBadge count={count} />
    </CartButton>
  );
}
