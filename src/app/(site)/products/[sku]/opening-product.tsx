"use client";

import Image from "next/image";
import { useParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pack, T } from "@/components/i18n";
import { Bone, ProductSkeleton } from "@/components/shop-skeleton";
import { productImageUrl } from "@/lib/product-image";
import { productArrived } from "../../open-motion";
import { type Opening, peekOpening } from "../../opening";
import { CARD_SIZES, PHOTO_FIT, PRODUCT_PHOTO, ProductImage } from "../../shop-ui";

/**
 * While a product's page loads: the photo, name and pack from the card that was tapped, in the
 * places the page has them, so the photo glides straight there instead of giving way to grey
 * boxes. Without a card to go on (a link from elsewhere), the plain placeholder.
 */
export function OpeningProduct() {
  const { sku } = useParams<{ sku: string }>();
  const [p] = useState(() => peekOpening(decode(sku)));
  useLayoutEffect(() => productArrived(decode(sku)), [sku]);
  if (!p) return <ProductSkeleton />;
  return (
    <div role="status" aria-busy="true" className="mx-auto min-h-dvh max-w-6xl px-4 pt-3 pb-10 sm:px-6 sm:py-8">
      <span className="sr-only">Loading…</span>
      <p className="flex min-w-0 items-center gap-2 text-sm text-leaf-900/55">
        <span className="shrink-0">
          <T>{"All products"}</T>
        </span>
        <span aria-hidden className="text-leaf-900/25">/</span>
        <span className="truncate">
          <T>{p.category}</T>
        </span>
      </p>
      <div className="mt-3 grid gap-5 sm:mt-4 sm:gap-8 lg:mt-6 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
        <div className="-mx-4 sm:mx-0">
          {/* The card's own copy of the photo: already on the phone, so it's there at once. */}
          <ProductImage p={p} morph eager className={PRODUCT_PHOTO(p)} />
        </div>
        <div className="min-w-0 lg:pt-3">
          <ProductHeading p={p} />
          <div className="mt-5 sm:mt-8">
            <Bone className="h-9 w-32" />
            <Bone className="mt-3 h-4 w-24" />
            <Bone className="mt-6 h-12 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The category, name and pack at the top of a product's page. */
export function ProductHeading({ p }: { p: Pick<Opening, "category" | "name" | "packSize" | "sku"> }) {
  return (
    <div>
      <p className="text-xs font-medium tracking-[0.16em] text-leaf-900/50 uppercase max-sm:hidden">
        <T>{p.category}</T>
      </p>
      {/* Chinese words stay whole (break-keep): lines break at the spaces around them, mid-word only when nothing else fits. */}
      <h1 className="font-display text-2xl break-keep wrap-anywhere leading-[1.2] font-semibold tracking-tight text-balance sm:mt-2.5 sm:text-[38px] sm:leading-[1.15]">{p.name}</h1>
      <p className="mt-2 text-sm text-leaf-900/55 sm:mt-3">
        {p.packSize && (
          <>
            <Pack>{p.packSize}</Pack>
            <span aria-hidden className="mx-2 text-leaf-900/25">·</span>
          </>
        )}
        <span className="font-mono text-[13px]">{p.sku}</span>
      </p>
    </div>
  );
}

/** Under the product page's large photo until it has loaded: the card's smaller copy of it, so the tile never blinks empty. */
export function PhotoUnderlay({ sku }: { sku: string }) {
  const [p] = useState(() => peekOpening(sku));
  const [done, setDone] = useState(false);
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => productArrived(sku), [sku]);
  useEffect(() => {
    const img = at.current?.parentElement?.querySelector<HTMLImageElement>("img:not([data-underlay])");
    if (!img) return;
    const loaded = () => setDone(true);
    if (img.complete && img.naturalWidth) queueMicrotask(loaded);
    img.addEventListener("load", loaded);
    return () => img.removeEventListener("load", loaded);
  }, []);
  return (
    <span ref={at} hidden={!p?.hasImage || done} className="absolute inset-0">
      {p?.hasImage && !done && <Image data-underlay src={productImageUrl(p)} alt="" fill sizes={CARD_SIZES} loading="eager" className={PHOTO_FIT} />}
    </span>
  );
}

/** Addresses hold the code encoded ("A%2F1"). */
function decode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
