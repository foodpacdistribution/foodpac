"use client";

import { useState } from "react";
import Link from "@/components/link";
import { useT } from "@/components/i18n";
import { cx } from "@/components/ui";
import { CUTS, packsFor, pieceSize, piecesPerSheet, productFor, SHEET, SHEETS_PER_PACK, sheetsPerWeek } from "./cuts";

type Sold = { sku: string; name: string; stock: number };

/** A sheet of nori, drawn to scale, that comes apart into the pieces each dish needs. */
export function NoriCutter({ products }: { products: Sold[] }) {
  const tr = useT();
  const [id, setId] = useState("half");
  const cut = CUTS.find((c) => c.id === id)!;
  const n = piecesPerSheet(cut);
  const [a, b] = pieceSize(cut);
  const product = productFor(cut.buy, products);

  return (
    <div className="grid items-center gap-x-8 gap-y-6 sm:grid-cols-[minmax(0,1fr)_13rem]">
      <div className="mx-auto w-full max-w-[17rem] sm:max-w-none">
        <div aria-hidden className="grid grid-cols-[minmax(0,1fr)_2.25rem] gap-y-2 text-xs text-leaf-900/60 tabular-nums">
          <div className="relative" style={{ aspectRatio: `${SHEET.width} / ${SHEET.height}` }}>
            {cut.rows.flatMap((height, row) => {
              const top = cut.rows.slice(0, row).reduce((t, h) => t + h, 0);
              return Array.from({ length: cut.cols }, (_, col) => (
                <span
                  key={`${id}-${row}-${col}`}
                  className={cx("nori-piece absolute", cut.offcut && row === cut.rows.length - 1 && "opacity-30")}
                  style={
                    {
                      left: `${(col / cut.cols) * 100}%`,
                      top: `${(top / SHEET.height) * 100}%`,
                      width: `${100 / cut.cols}%`,
                      height: `${(height / SHEET.height) * 100}%`,
                      backgroundSize: `${cut.cols * 100}% ${(SHEET.height / height) * 100}%`,
                      backgroundPosition: `${cut.cols > 1 ? (col / (cut.cols - 1)) * 100 : 0}% ${height < SHEET.height ? (top / (SHEET.height - height)) * 100 : 0}%`,
                      "--dx": `${(col - (cut.cols - 1) / 2) * 7}px`,
                      "--dy": `${(row - (cut.rows.length - 1) / 2) * 7}px`,
                    } as React.CSSProperties
                  }
                />
              ));
            })}
          </div>
          <span className="flex items-center pl-3 whitespace-nowrap">21 cm</span>
          <span className="pt-5 text-center">19 cm</span>
        </div>
      </div>

      <div>
        <fieldset>
          <legend className="text-sm font-semibold">{tr("What are you making?")}</legend>
          <div className="mt-3 flex flex-wrap gap-2 sm:flex-col">
            {CUTS.map((c) => (
              <label
                key={c.id}
                className={cx(
                  "flex min-h-11 cursor-pointer items-center rounded-md px-3.5 py-2 text-sm leading-tight font-medium ring-1 transition-colors ring-inset has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-leaf-700",
                  c.id === id ? "bg-leaf-900 text-white ring-leaf-900" : "bg-white text-leaf-950 ring-leaf-950/20 hover:ring-leaf-950/45",
                )}
              >
                <input type="radio" name="nori-cut" value={c.id} checked={c.id === id} onChange={() => setId(c.id)} className="sr-only" />
                {tr(c.label)}
              </label>
            ))}
          </div>
        </fieldset>
        <div aria-live="polite" className="mt-5 sm:min-h-44">
          <p className="font-display text-xl leading-tight font-semibold tracking-tight">
            {cut.offcut ? tr("One piece from a sheet") : n === 1 ? tr("One whole sheet") : tr("{n} pieces from a sheet", { n })}
          </p>
          <p className="mt-1 text-sm text-leaf-900/70 tabular-nums">{tr("{a} × {b} cm each", { a, b })}</p>
          <p className="mt-2 text-sm leading-relaxed text-leaf-900/70">{tr(cut.text)}</p>
          {product && (
            <Link href={`/products/${encodeURIComponent(product.sku)}`} className="mt-3 inline-block py-1 text-sm font-semibold text-leaf-800 underline decoration-leaf-800/30 underline-offset-2 hover:decoration-leaf-800">
              {product.name}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

const field = "mt-1.5 h-12 w-full rounded-md border border-leaf-950/20 bg-white px-3.5 text-base text-leaf-950 focus:border-leaf-600 focus:ring-2 focus:ring-leaf-600/20 focus:outline-none";
const clamp = (v: string, max: number) => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));

/** What a kitchen makes in a day → the packets it goes through in a week. */
export function SheetCalculator({ products }: { products: Sold[] }) {
  const tr = useT();
  const [id, setId] = useState("half");
  const [perDay, setPerDay] = useState("60");
  const [days, setDays] = useState("6");
  const cut = CUTS.find((c) => c.id === id)!;
  const sheets = sheetsPerWeek(cut, clamp(perDay, 100000), clamp(days, 7));
  const packs = packsFor(sheets);
  const product = productFor(cut.buy, products);

  return (
    <div className="grid gap-x-10 gap-y-8 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:items-end">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <label className="block text-sm font-semibold">
          {tr("What are you making?")}
          <select value={id} onChange={(e) => setId(e.target.value)} className={cx(field, "font-normal")}>
            {CUTS.map((c) => (
              <option key={c.id} value={c.id}>
                {tr(c.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-semibold">
          {tr("How many a day")}
          <input type="number" inputMode="numeric" min={0} max={100000} value={perDay} onChange={(e) => setPerDay(e.target.value)} className={cx(field, "font-normal tabular-nums")} />
        </label>
        <label className="block text-sm font-semibold">
          {tr("Days open a week")}
          <input type="number" inputMode="numeric" min={0} max={7} value={days} onChange={(e) => setDays(e.target.value)} className={cx(field, "font-normal tabular-nums")} />
        </label>
      </div>
      <output className="block">
        <span className="block font-display text-3xl font-semibold tracking-tight tabular-nums">
          {tr(packs === 1 ? "{n} packet a week" : "{n} packets a week", { n: packs.toLocaleString("en-AU") })}
        </span>
        {product && (
          <Link href={`/products/${encodeURIComponent(product.sku)}`} className="mt-1 inline-block py-1 text-sm font-semibold text-leaf-800 underline decoration-leaf-800/30 underline-offset-2 hover:decoration-leaf-800">
            {product.name}
          </Link>
        )}
        <span className="mt-1 block text-sm text-leaf-900/70 tabular-nums">
          {tr("You use {n} whole sheets a week. A packet has {pack}.", { n: sheets.toLocaleString("en-AU"), pack: SHEETS_PER_PACK })} {tr("Allow a few extra for torn sheets and trimming.")}
        </span>
      </output>
    </div>
  );
}
