"use client";

import { Check, ChevronDown, LayoutGrid, List } from "lucide-react";
import { useRouter } from "next/navigation";
import { addTransitionType, createContext, startTransition, use, useOptimistic, useState, useTransition } from "react";
import { T, useT } from "@/components/i18n";
import Link from "@/components/link";
import { cx, Spinner } from "@/components/ui";

import { type CatalogLayout, VIEW_COOKIE } from "./catalog-layout";

type View = {
  view: CatalogLayout;
  setView: (v: CatalogLayout) => void;
  /** Goes to another sort, filter or batch of the list; `busy` until it's there. */
  go: (href: string, opts?: { now?: () => void; append?: boolean }) => void;
  busy: boolean;
};
const ViewContext = createContext<View>({ view: "grid", setView: () => {}, go: () => {}, busy: false });

/** Holds the grid/list choice for the toolbar switch and the product grid below it, and whether the list is being fetched. */
export function CatalogView({ initial, children }: { initial: CatalogLayout; children: React.ReactNode }) {
  const [view, setViewState] = useState(initial);
  const router = useRouter();
  const [busy, start] = useTransition();
  const setView = (v: CatalogLayout) => {
    // The list crossfades between the two layouts, as it does between categories.
    startTransition(() => {
      addTransitionType("nav");
      setViewState(v);
    });
    document.cookie = `${VIEW_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax`;
  };
  const go: View["go"] = (href, opts) =>
    start(() => {
      opts?.now?.();
      // More of the same list is just added to the end; another list fades in.
      router.push(href, { scroll: false, transitionTypes: opts?.append ? [] : ["nav"] });
    });
  return <ViewContext value={{ view, setView, go, busy }}>{children}</ViewContext>;
}

/** Photos in a grid, or compact rows with a small photo (faster for customers who know what they want). */
export function ViewToggle() {
  const tr = useT();
  const { view, setView } = use(ViewContext);
  return (
    <div role="radiogroup" aria-label={tr("Layout")} className="inline-flex h-9 shrink-0 items-center rounded-md bg-white p-0.5 ring-1 ring-leaf-950/15">
      {(
        [
          ["grid", LayoutGrid, "Grid"],
          ["list", List, "List"],
        ] as const
      ).map(([v, Icon, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={view === v}
          aria-label={tr(label)}
          title={tr(label)}
          onClick={() => setView(v)}
          className={cx("grid h-8 w-9 place-items-center rounded transition-colors active:scale-90", view === v ? "bg-leaf-950 text-white" : "text-leaf-900/60 hover:text-leaf-950")}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}

/** The products, as cards in a grid or as rows (ProductCard reads `data-view`). */
export function ProductGrid({ children }: { children: React.ReactNode }) {
  const { view, busy } = use(ViewContext);
  return (
    <div data-view={view} aria-busy={busy || undefined} className={cx("group/view mt-4 grid transition-opacity duration-200", busy && "opacity-55", view === "list" ? "grid-cols-1 gap-2 lg:grid-cols-2" : "grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3")}>
      {children}
    </div>
  );
}

/** Sort order as one compact menu (phones), going to the matching link. */
export function SortSelect({ value, options }: { value: string; options: { value: string; label: string; href: string }[] }) {
  const tr = useT();
  const { go, busy } = use(ViewContext);
  // The choice shows at once; the list follows.
  const [shown, show] = useOptimistic(value);
  return (
    <label className="relative inline-flex h-9 w-full min-w-0 items-center rounded-md bg-white ring-1 ring-leaf-950/15">
      <span className="sr-only">{tr("Sort")}</span>
      <select
        value={shown}
        onChange={(e) => {
          const o = options.find((x) => x.value === e.target.value);
          if (o) go(o.href, { now: () => show(o.value) });
        }}
        className="h-full w-full min-w-0 appearance-none truncate bg-transparent pr-8 pl-3 text-sm font-medium text-leaf-950 outline-none"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {tr(o.label)}
          </option>
        ))}
      </select>
      {busy ? <Spinner className="absolute right-2.5 size-4 text-leaf-900/50" /> : <ChevronDown className="pointer-events-none absolute right-2.5 size-4 text-leaf-900/50" />}
    </label>
  );
}

const plainClick = (e: React.MouseEvent) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0);

/** "In stock only": ticks at once, then the list follows. */
export function StockToggle({ on, href }: { on: boolean; href: string }) {
  const { go } = use(ViewContext);
  const [shown, show] = useOptimistic(on);
  return (
    <Link
      href={href}
      scroll={false}
      onClick={(e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        go(href, { now: () => show(!on) });
      }}
      className={cx(
        "ml-auto flex h-9 shrink-0 items-center gap-2 rounded-md px-3 whitespace-nowrap transition-colors",
        shown ? "bg-leaf-950 font-medium text-white" : "bg-white text-leaf-900/75 ring-1 ring-leaf-950/15 hover:ring-leaf-950/35",
      )}
    >
      <span className={cx("grid size-4 place-items-center rounded-sm border transition-colors", shown ? "border-white bg-white text-leaf-950" : "border-leaf-900/35")}>
        {shown && <Check className="size-3 animate-pop" strokeWidth={3} />}
      </span>
      <T>{"In stock only"}</T>
    </Link>
  );
}

/** Adds the next batch to the end of the list, keeping the reader's place. */
export function ShowMore({ href, n }: { href: string; n: number }) {
  const { go, busy } = use(ViewContext);
  return (
    <Link
      href={href}
      scroll={false}
      aria-disabled={busy || undefined}
      onClick={(e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        if (!busy) go(href, { append: true });
      }}
      className="inline-flex h-11 items-center gap-2 rounded-md bg-white px-6 text-sm font-semibold text-leaf-900 ring-1 ring-leaf-950/20 transition-[background-color,box-shadow,scale] hover:bg-leaf-50 hover:ring-leaf-950/35 active:scale-[0.97]"
    >
      {busy && <Spinner className="size-4" />}
      <T vars={{ n }}>{"Show more ({n} more)"}</T>
    </Link>
  );
}
