"use client";

import { ArrowLeftRight, Store } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { SHOP_COOKIE } from "@/lib/shop-cookie";
import { T, useT } from "./i18n";
import Link from "./link";

type Shop = { id: string; code: string; name: string };

/**
 * For an owner of several shops: which one they're ordering for, always in view under the menu, and
 * the way to another. Also keeps tabs honest: one left open on another shop reloads when it's come
 * back to, so nothing is added to the wrong shop's cart.
 */
export function ShopStrip({ shop, shops }: { shop: Shop; shops: Shop[] }) {
  const tr = useT();
  const pathname = usePathname();
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const now = new RegExp(`(?:^|; )${SHOP_COOKIE}=([^;]+)`).exec(document.cookie)?.[1];
      if (now && now !== shop.id && shops.some((s) => s.id === now)) window.location.reload();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, [shop.id, shops]);
  // Back to where they are after switching, unless that page is one of this shop's own (an order).
  const back = /^\/(portal\/(orders|track)\/|checkout)/.test(pathname) ? "" : `?next=${encodeURIComponent(pathname)}`;
  return (
    <div className="shop-strip border-t border-leaf-950/10 bg-leaf-50">
      <div className="mx-auto flex h-9 max-w-6xl items-center gap-2 px-4 text-xs text-leaf-900 sm:px-6">
        <Store className="size-3.5 shrink-0 text-leaf-700" />
        <span className="min-w-0 truncate">
          <T>{"Ordering for"}</T> <strong className="font-semibold">{shop.name}</strong> <span className="font-mono text-leaf-900/60">{shop.code}</span>
        </span>
        <Link href={`/choose-shop${back}`} prefetch={false} aria-label={tr("Switch shop")} className="ml-auto inline-flex h-9 shrink-0 items-center gap-1 font-semibold text-leaf-800 hover:underline">
          <ArrowLeftRight className="size-3.5" /> <T>{"Switch shop"}</T>
        </Link>
      </div>
    </div>
  );
}
