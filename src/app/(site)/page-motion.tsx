"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, ViewTransition } from "react";
import { watchLinks } from "./kept-page";
import { arrivesStill, notePage, watchBack } from "./open-motion";

const phone = {
  subscribe(cb: () => void) {
    const m = matchMedia("(max-width: 639px)");
    m.addEventListener("change", cb);
    return () => m.removeEventListener("change", cb);
  },
  get: () => matchMedia("(max-width: 639px)").matches,
};
const useOnPhone = () => useSyncExternalStore(phone.subscribe, phone.get, () => false);

/**
 * Moving between the shop's pages. Wider screens: the browser's view transition (the old page fades,
 * the new one rises in). Phones: a short fade of the new page, since a view transition has to freeze
 * the screen and photograph a list thousands of pixels long; opening a product and going back from
 * it have their own movement (open-motion).
 */
export function PageMotion({ className, children }: { className?: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const onPhone = useOnPhone();
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(pathname);
  useEffect(watchBack, []);
  useEffect(watchLinks, []);
  useLayoutEffect(() => {
    notePage(pathname);
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (arrivesStill() || !matchMedia("(max-width: 639px)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Opacity alone: a transform would hold the page's own fixed bars inside it.
    const a = box.current?.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    return () => a?.cancel();
  }, [pathname]);
  return (
    <ViewTransition update={onPhone ? "none" : { nav: "page-nav", default: "none" }} default="none">
      <div ref={box} className={className}>
        {children}
      </div>
    </ViewTransition>
  );
}

/** The product list beside the category menu: on wider screens only it changes when a category is picked. */
export function ListMotion({ className, children }: { className?: string; children: React.ReactNode }) {
  const onPhone = useOnPhone();
  return (
    <ViewTransition update={onPhone ? "none" : { nav: "list-nav", default: "none" }} default="none">
      <section className={className}>{children}</section>
    </ViewTransition>
  );
}

/**
 * A product's photo: on wider screens it glides between its card and its page (view transition). Not
 * from one list to another ("list" links): dozens of photos crossing the page at once made it stutter.
 */
export function PhotoMotion({ id, children }: { id: string; children: React.ReactNode }) {
  const onPhone = useOnPhone();
  return (
    <ViewTransition name={`product-${id}`} share={onPhone ? "none" : { nav: "morph", list: "none", default: "none" }} default="none">
      {children}
    </ViewTransition>
  );
}
