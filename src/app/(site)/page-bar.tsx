"use client";

import { useRef } from "react";
import { useBottomBar } from "@/components/bottom-bar";

/** A page's own bar at the bottom of a phone's screen (cart, checkout). */
export function PageBar({ className, children }: { className: string; children: React.ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useBottomBar(bar, true);
  return (
    <div ref={bar} className={className}>
      {children}
    </div>
  );
}
