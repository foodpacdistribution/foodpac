"use client";

import { Printer } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/components/i18n";
import { btn, Spinner } from "@/components/ui";
import { MAX_PRINT, printInvoicesHref } from "@/lib/invoice-print";

/**
 * Opens the chosen orders' invoices in a new tab and prints them, leaving the list and its ticks
 * as they are. A plain link, not next/link: hovering it shouldn't load every invoice.
 */
export function PrintInvoicesLink({ by, ids }: { by: "ids" | "deliveries"; ids: string[] }) {
  const tr = useT();
  const label = (
    <>
      <Printer className="size-3.5" /> {tr("Print invoices ({n})", { n: ids.length })}
    </>
  );
  if (ids.length === 0 || ids.length > MAX_PRINT)
    return (
      <span title={ids.length ? tr("Up to {n} invoices at a time", { n: MAX_PRINT }) : tr("These orders have no invoice here")}>
        <button type="button" disabled className={btn("secondary", "sm")}>
          {label}
        </button>
      </span>
    );
  return (
    <a href={printInvoicesHref(by, ids)} target="_blank" className={btn("secondary", "sm")}>
      {label}
    </a>
  );
}

/** Waits until every logo, photo and signature on the sheets has loaded (or failed), 20 s at most. */
async function imagesReady() {
  const images = [...document.querySelectorAll<HTMLImageElement>(".invoice-sheet img, .pick-list img")];
  // A lazy image far down the page wouldn't start loading until scrolled to.
  for (const img of images) img.loading = "eager";
  const loaded = images.map((img) =>
    img.complete
      ? undefined
      : new Promise<void>((done) => {
          img.addEventListener("load", () => done(), { once: true });
          img.addEventListener("error", () => done(), { once: true });
        }),
  );
  await Promise.race([Promise.all(loaded), new Promise((r) => setTimeout(r, 20_000))]);
}

/** Prints the page once its images are in, so none come out blank; with `auto`, straight away once. */
export function PrintAllButton({
  auto,
  label = "Print / save PDF",
  className = "inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-leaf-700 px-4 text-sm font-semibold text-white disabled:opacity-60",
}: {
  auto: boolean;
  label?: string;
  className?: string;
}) {
  const tr = useT();
  const [waiting, setWaiting] = useState(false);
  const printed = useRef(false);
  const print = useCallback(async () => {
    setWaiting(true);
    await imagesReady();
    setWaiting(false);
    window.print();
  }, []);
  useEffect(() => {
    if (!auto) return;
    // Cleared if the page goes away first (and by React's double mount in development).
    const t = setTimeout(() => {
      if (printed.current) return;
      printed.current = true;
      void print();
    }, 300);
    return () => clearTimeout(t);
  }, [auto, print]);
  return (
    <button type="button" disabled={waiting} onClick={print} className={className}>
      {waiting ? <Spinner /> : <Printer className="size-4" />} {tr(label)}
    </button>
  );
}
