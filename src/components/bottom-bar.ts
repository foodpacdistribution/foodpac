"use client";

import { useEffect } from "react";

// How much of the bottom of the screen a bar takes (cart, buy, checkout), for what sits above it: the
// back-to-top button and toasts. Set on those alone: a variable on the whole page makes the browser
// work out every element's style again, in the middle of moving between pages.

const bars = new Map<symbol, number>();
export const bottomBar = () => Math.max(0, ...bars.values());
const apply = () => document.querySelectorAll<HTMLElement>("[data-above-bar]").forEach((el) => el.style.setProperty("--buy-bar", `${bottomBar()}px`));

/** While `show` on narrow screens, the bar in `ref` takes up its height. */
export function useBottomBar(ref: React.RefObject<HTMLElement | null>, show: boolean) {
  useEffect(() => {
    if (!show || !matchMedia("(max-width: 1023px)").matches) return;
    const id = Symbol();
    bars.set(id, ref.current?.offsetHeight ?? 0);
    apply();
    return () => {
      bars.delete(id);
      apply();
    };
  }, [ref, show]);
}
