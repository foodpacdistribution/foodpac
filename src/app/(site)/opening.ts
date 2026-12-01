import type { CatalogItem } from "@/lib/shop";

/** What a product card already shows, kept so the product's page can open with it straight away. */
export type Opening = Pick<CatalogItem, "id" | "sku" | "name" | "category" | "packSize" | "hasImage" | "imageAt">;

// Only ever set by a tap in the browser; on the server (and on a page loaded afresh) it's empty.
let opening: Opening | null = null;

export function noteOpening(p: Opening) {
  opening = p;
}

/** The product just tapped, if it's the one at this address. */
export function peekOpening(sku: string): Opening | null {
  return opening?.sku === sku ? opening : null;
}
