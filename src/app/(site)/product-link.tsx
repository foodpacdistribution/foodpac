"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import Link from "@/components/link";
import { openProduct, opensWithMotion } from "./open-motion";
import { noteOpening, type Opening } from "./opening";

/**
 * A card's link to its product: remembers what the card shows, so the page opens with it at once (see
 * OpeningProduct). On phones the photo flies to the page (open-motion); elsewhere it glides there
 * with the browser's view transition.
 */
export function ProductLink({ p, className, children }: { p: Opening; className?: string; children: React.ReactNode }) {
  const router = useRouter();
  const href = `/products/${encodeURIComponent(p.sku)}`;
  return (
    <Link
      href={href}
      onClick={(e) => {
        noteOpening(p);
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0 || !opensWithMotion()) return;
        e.preventDefault();
        const tile = e.currentTarget.closest("[data-product-card]")?.querySelector<HTMLElement>("[data-tile]") ?? null;
        // Not a "nav" transition: the movement is all in open-motion, which also makes the history entry.
        openProduct(p.sku, tile, p.hasImage, () => startTransition(() => router.replace(href, { transitionTypes: ["open"] })));
      }}
      className={className}
    >
      {children}
    </Link>
  );
}
