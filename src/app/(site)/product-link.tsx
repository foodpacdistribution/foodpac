"use client";

import Link from "@/components/link";
import { noteOpening, type Opening } from "./opening";

/** A card's link to its product: remembers what the card shows, so the page opens with it at once (see OpeningProduct). */
export function ProductLink({ p, className, children }: { p: Opening; className?: string; children: React.ReactNode }) {
  return (
    <Link href={`/products/${encodeURIComponent(p.sku)}`} onClick={() => noteOpening(p)} className={className}>
      {children}
    </Link>
  );
}
