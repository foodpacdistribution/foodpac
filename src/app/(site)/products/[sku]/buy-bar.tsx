"use client";

import { useEffect, useRef, useState } from "react";
import { useBottomBar } from "@/components/bottom-bar";
import { cx } from "@/components/ui";

/**
 * Phones: once the main price and buttons (`watch`, an element id) have scrolled up out of view,
 * a bar with the same essentials stays at the bottom of the screen.
 */
export function BuyBar({ watch, children }: { watch: string; children: React.ReactNode }) {
  const [show, setShow] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = document.getElementById(watch);
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setShow(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, [watch]);
  // The back-to-top button sits above the bar.
  useBottomBar(bar, show);
  return (
    <div
      ref={bar}
      inert={!show}
      className={cx(
        "buy-bar fixed inset-x-0 bottom-0 z-30 border-t border-leaf-950/10 bg-cream px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] transition-[translate,box-shadow] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] lg:hidden",
        show ? "translate-y-0 shadow-[0_-8px_24px_-12px_rgb(17_58_39/0.25)]" : "translate-y-full",
      )}
    >
      {children}
    </div>
  );
}
