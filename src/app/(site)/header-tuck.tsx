"use client";

import { useEffect, useRef } from "react";

/**
 * Phones: scrolling down slides the search row up under the top edge, leaving just the categories
 * and more room for products; scrolling up a little brings it back. Marks the header (its parent)
 * with data-tucked; the movement itself is CSS (globals.css).
 */
export function HeaderTuck() {
  const at = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const header = at.current?.parentElement;
    if (!header) return;
    const phone = matchMedia("(max-width: 767px)");
    // Where the current run up or down the page started.
    let last = scrollY;
    let turn = scrollY;
    let down = false;
    const tuck = (on: boolean) => (on ? (header.dataset.tucked = "") : delete header.dataset.tucked);
    const onScroll = () => {
      const y = Math.max(0, scrollY);
      if (y === last) return;
      if (y > last !== down) {
        down = y > last;
        turn = last;
      }
      last = y;
      if (!phone.matches || y < 160) return tuck(false);
      // Not from under someone typing in it.
      if (down && y - turn > 32 && !header.contains(document.activeElement?.closest("input") ?? null)) tuck(true);
      else if (!down && turn - y > 12) tuck(false);
    };
    const show = () => tuck(false);
    window.addEventListener("scroll", onScroll, { passive: true });
    header.addEventListener("focusin", show);
    return () => {
      window.removeEventListener("scroll", onScroll);
      header.removeEventListener("focusin", show);
    };
  }, []);
  return <span ref={at} hidden />;
}
