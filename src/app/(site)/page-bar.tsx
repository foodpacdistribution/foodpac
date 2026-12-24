"use client";

import { useEffect, useRef, useState } from "react";
import { useBottomBar } from "@/components/bottom-bar";
import { cx } from "@/components/ui";

/**
 * A page's own bar at the bottom of a phone's screen (cart, checkout). With `unless` (an element's
 * id) it steps aside while that element is on screen above it, so the same button isn't there twice.
 */
export function PageBar({ className, unless, children }: { className: string; unless?: string; children: React.ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(true);
  useEffect(() => {
    const el = unless ? document.getElementById(unless) : null;
    if (!el) return;
    // The strip the bar covers doesn't count as on screen.
    const io = new IntersectionObserver(([e]) => setShow(!e.isIntersecting), { rootMargin: `0px 0px -${bar.current?.offsetHeight ?? 0}px 0px`, threshold: 0.9 });
    io.observe(el);
    return () => io.disconnect();
  }, [unless]);
  useBottomBar(bar, show);
  return (
    <div ref={bar} inert={!show} className={cx(className, unless && "transition-[translate,visibility] duration-300 ease-out", unless && (show ? "visible translate-y-0" : "invisible translate-y-full"))}>
      {children}
    </div>
  );
}
