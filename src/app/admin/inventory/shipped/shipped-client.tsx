"use client";

import { ArrowLeft, FileUp, Truck } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { leaveOutDriverInvoices, runShippedInvoices } from "@/app/actions/products";
import { FormError, Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, cx, inputCls, PageHeader } from "@/components/ui";
import type { WaitingDocket } from "@/lib/docket-stock";
import type { ShippedInvoiceIn, ShippedLine, ShippedPicks, ShippedResult } from "@/lib/shipped-stock";
import { formatCartons } from "@/lib/stock-units";

const SKIP = "__skip";

/**
 * Takes the goods on invoices printed by the old system off stock: the invoice PDFs are read in
 * the browser, each line is matched to a product by name, and what comes off is shown first.
 * An invoice already taken off is never taken off again. Invoices the drivers photographed come
 * off by themselves when they go on a route; the ones with a line that couldn't be matched for sure
 * are listed here (`waiting`) to finish the same way.
 */
export function ShippedClient({ waiting }: { waiting: WaitingDocket[] }) {
  const tr = useT();
  const [invoices, setInvoices] = useState<ShippedInvoiceIn[]>([]);
  const [picks, setPicks] = useState<ShippedPicks>({});
  const [result, setResult] = useState<ShippedResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const file = useRef<HTMLInputElement>(null);

  const check = (list: ShippedInvoiceIn[], p: ShippedPicks, apply = false) =>
    start(async () => {
      setError(null);
      const r = await runShippedInvoices(list, p, apply);
      if (!r.ok) return setError(r.error);
      if (apply) {
        setToast({ id: Date.now(), text: r.message ?? tr("Stock updated"), tone: "ok" });
        setInvoices([]);
        setPicks({});
        setResult(null);
        setSkipped([]);
        return;
      }
      setResult(r.data!);
    });

  async function onFiles(files: File[]) {
    if (!files.length) return;
    setError(null);
    setReading(true);
    try {
      const [{ readPdfPages }, { invoiceGoods, PdfReadError }] = await Promise.all([import("@/lib/pdf-read"), import("@/lib/pdf-table")]);
      const found: ShippedInvoiceIn[] = [];
      const failed: string[] = [];
      for (const f of files) {
        try {
          const docs = invoiceGoods(await readPdfPages(f));
          if (!docs.length) failed.push(`${f.name}: ${tr("No item table found")}`);
          for (const d of docs) {
            if (d.number) found.push({ number: d.number, customer: d.customer, goods: d.goods });
            else failed.push(`${f.name}: ${tr("No invoice number found")}${d.customer ? ` (${d.customer})` : ""}`);
          }
        } catch (e) {
          failed.push(`${f.name}: ${e instanceof PdfReadError ? tr(e.message) : (e as Error).message}`);
        }
      }
      const all = [...invoices, ...found];
      setInvoices(all);
      setSkipped((s) => [...s, ...failed]);
      if (all.length) check(all, picks);
    } finally {
      setReading(false);
      if (file.current) file.current.value = "";
    }
  }

  const pick = (key: string, value: string) => {
    const next = { ...picks };
    if (value === "") delete next[key];
    else next[key] = value === SKIP ? null : value;
    setPicks(next);
    check(invoices, next);
  };

  const live = result?.invoices.filter((i) => !i.done) ?? [];
  const done = result?.invoices.filter((i) => i.done) ?? [];
  const toCheck = live.flatMap((inv) => inv.lines.filter((l) => l.error || l.skipped || l.match === "picked" || l.match === "remembered").map((l) => ({ inv, l })));
  const suggested = toCheck.filter(({ l }) => l.suggestion && !(l.key in picks));
  const acceptSuggestions = () => {
    const next = { ...picks };
    for (const { l } of suggested) next[l.key] = l.suggestion!.id;
    setPicks(next);
    check(invoices, next);
  };
  const lineCount = live.reduce((n, i) => n + i.lines.filter((l) => l.units).length, 0);

  // Driver invoices with a number and goods are checked like uploaded ones; the rest can only be left out (or their PDF uploaded).
  const checkable = waiting.filter((w) => w.number && w.goods.length);
  const loadWaiting = () => {
    const have = new Set(invoices.map((i) => i.number));
    const all = [...invoices, ...checkable.filter((w) => !have.has(w.number)).map(({ number, customer, goods }) => ({ number, customer, goods }))];
    setInvoices(all);
    check(all, picks);
  };
  const leaveOut = (ids: string[]) =>
    start(async () => {
      setError(null);
      const r = await leaveOutDriverInvoices(ids);
      if (!r.ok) return setError(r.error);
      setToast({ id: Date.now(), text: r.message ?? tr("Done"), tone: "ok" });
    });

  return (
    <>
      <Link href="/admin/inventory" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> {tr("Inventory")}
      </Link>
      <PageHeader
        title={tr("Shipped invoices")}
        subtitle={tr("Upload the invoice PDFs from the old system: the goods on them come off stock. Each line is matched to a product by its name, and nothing is saved until you've checked what comes off. An invoice is only ever taken off once.")}
      />
      {waiting.length > 0 && (
        <Card className="mb-4 overflow-x-auto">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
            <Truck className="size-5 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{tr("Driver invoices still to take off stock: {n}", { n: waiting.length })}</p>
              <p className="text-xs text-slate-500">
                {tr("These went out with a driver, but a line couldn't be matched to a product for sure, so nothing came off yet. Check them and pick the products; what you pick is remembered.")}
              </p>
            </div>
            {checkable.length > 0 && (
              <button className={btn("primary", "sm")} disabled={pending || reading} onClick={loadWaiting}>
                {tr("Check {n} invoices", { n: checkable.length })}
              </button>
            )}
          </div>
          <table className="w-full min-w-[640px] text-sm">
            <tbody>
              {waiting.map((w) => (
                <tr key={w.docketId} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 whitespace-nowrap text-slate-500 tabular-nums">{w.date}</td>
                  <td className="px-2 py-2">
                    <p className="font-medium text-slate-900">{w.number || tr("No invoice number")}</p>
                    <p className="text-xs text-slate-500">{w.customer}</p>
                  </td>
                  <td className="px-2 py-2 text-xs text-slate-600">
                    {w.goods.length ? tr("{n} lines", { n: w.goods.length }) : <span className="text-amber-700">{tr("No goods read from the photo: upload its PDF below")}</span>}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button className={btn("ghost", "sm")} disabled={pending} onClick={() => leaveOut([w.docketId])}>
                      {tr("Leave out")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Card className="p-4">
        {/* Drop the PDFs here, or click to choose them (many at once). */}
        <div
          role="button"
          tabIndex={0}
          aria-disabled={reading || pending}
          onClick={() => !reading && !pending && file.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !reading && !pending && file.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!reading && !pending) onFiles([...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf"));
          }}
          className={cx(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
            dragging ? "border-blue-500 bg-blue-50" : "border-slate-300 hover:border-blue-400 hover:bg-slate-50",
            (reading || pending) && "pointer-events-none opacity-60",
          )}
        >
          <FileUp className="size-8 text-blue-600" />
          <p className="text-sm font-semibold text-slate-900">{reading ? tr("Reading…") : pending ? tr("Checking…") : tr("Upload invoice PDFs")}</p>
          <p className="text-xs text-slate-500">{tr("Drag the invoice PDFs here, or click to choose them. You can pick many at once.")}</p>
        </div>
        <input ref={file} type="file" accept=".pdf,application/pdf" multiple className="hidden" onChange={(e) => onFiles([...(e.target.files ?? [])])} />
        <div className="mt-3 flex flex-wrap items-center gap-2 empty:hidden">
          {invoices.length > 0 && (
            <>
              <span className="text-sm text-slate-600">{tr("{n} invoices", { n: invoices.length })}</span>
              <button
                className={btn("ghost", "sm")}
                disabled={pending}
                onClick={() => {
                  setInvoices([]);
                  setPicks({});
                  setResult(null);
                  setSkipped([]);
                }}
              >
                {tr("Start again")}
              </button>
            </>
          )}
        </div>
        {skipped.length > 0 && (
          <div className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
            <p className="font-medium">{tr("Not read:")}</p>
            {skipped.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </div>
        )}
        <FormError message={error} />
      </Card>

      {result && (
        <>
          {done.length > 0 && (
            <Card className="mt-4 p-4">
              <p className="text-sm font-semibold">{tr("{n} invoices already taken off, left out", { n: done.length })}</p>
              <p className="mt-1 text-xs text-slate-500">
                {done.map((i) => `${i.number}${i.done === "twice" ? ` (${tr("listed twice")})` : ""}`).join(" · ")}
              </p>
            </Card>
          )}

          {toCheck.length > 0 && (
            <Card className="mt-4 overflow-x-auto">
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
                <div>
                  <p className="text-sm font-semibold">{tr("Lines to check")}</p>
                  <p className="text-xs text-slate-500">
                    {result.unresolved > 0
                      ? tr("{n} lines need a product: pick one, or leave the line out.", { n: result.unresolved })
                      : tr("Lines picked by hand or left out. What you pick is remembered for the next invoices.")}
                  </p>
                </div>
                {suggested.length > 0 && (
                  <button className={btn("secondary", "sm", "ml-auto")} disabled={pending} onClick={acceptSuggestions}>
                    {tr("Accept {n} suggested products", { n: suggested.length })}
                  </button>
                )}
              </div>
              <table className="w-full min-w-[760px] text-sm">
                <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">{tr("On the invoice")}</th>
                    <th className="px-2 py-2 font-medium">{tr("Quantity")}</th>
                    <th className="px-4 py-2 font-medium">{tr("Product")}</th>
                  </tr>
                </thead>
                <tbody>
                  {toCheck.map(({ inv, l }) => (
                    <tr key={l.key} className={cx("border-b border-line align-top last:border-0", l.error && "bg-red-50/60")}>
                      <td className="px-4 py-2">
                        <p className="font-medium text-slate-900">{l.name}</p>
                        <p className="text-xs text-slate-500">
                          {inv.number}
                          {inv.customer && ` · ${inv.customer}`}
                        </p>
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap tabular-nums">{lineQty(l)}</td>
                      <td className="px-4 py-2">
                        <select
                          className={cx(inputCls, "max-w-md")}
                          value={l.skipped ? SKIP : l.key in picks ? (picks[l.key] ?? SKIP) : ""}
                          disabled={pending}
                          onChange={(e) => pick(l.key, e.target.value)}
                        >
                          <option value="">{tr("Pick a product…")}</option>
                          {l.candidates.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.id === l.suggestion?.id ? `★ ${c.name} (${c.sku})` : `${c.name} (${c.sku})`}
                            </option>
                          ))}
                          <option value={SKIP}>{tr("Leave this line out")}</option>
                        </select>
                        {l.match === "remembered" && !(l.key in picks) && <p className="mt-1 text-xs text-emerald-700">{tr("As picked last time")}</p>}
                        {l.suggestion && <p className="mt-1 text-xs text-amber-700">{tr("Suggested: {name}", { name: `${l.suggestion.name} (${l.suggestion.sku})` })}</p>}
                        {l.error && <p className="mt-1 text-xs font-medium text-red-600">{tr(l.error)}</p>}
                        {l.units !== undefined && l.product && (
                          <p className="mt-1 text-xs text-slate-500">
                            {tr("Takes off {n}", { n: unitsText(l.units, l.product.unit, l.product.perCarton) })}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card className="mt-4 overflow-x-auto">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
              <p className="text-sm font-semibold">
                {tr("{n} products from {m} invoices", { n: result.products.length, m: live.length })}
                <span className="ml-2 font-normal text-slate-500">{tr("{n} lines", { n: lineCount })}</span>
              </p>
              <button className={btn("primary", "sm", "ml-auto")} disabled={pending || !live.length || result.unresolved > 0} onClick={() => check(invoices, picks, true)}>
                {tr("Take off stock for {n} invoices", { n: live.length })}
              </button>
            </div>
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-medium">{tr("Product")}</th>
                  <th className="px-2 py-2 text-right font-medium">{tr("Stock now")}</th>
                  <th className="px-2 py-2 text-right font-medium">{tr("Shipped")}</th>
                  <th className="px-4 py-2 text-right font-medium">{tr("New stock")}</th>
                </tr>
              </thead>
              <tbody>
                {result.products.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">
                      <p className="font-medium text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-500">
                        {p.sku} · {tr(p.unit)}
                        {p.perCarton ? ` · ${p.perCarton}/ctn` : ""} · {tr("{n} invoices", { n: p.invoices })}
                      </p>
                      {p.short && <p className="text-xs text-amber-700">{tr("More went out than is in stock: stock goes to 0")}</p>}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{p.oldStock}</td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {p.takeOff}
                      {p.perCarton && <span className="block text-[11px] text-slate-500">{formatCartons(p.takeOff, p.perCarton)}</span>}
                    </td>
                    <td className="px-4 py-2 text-right font-semibold tabular-nums">
                      {p.newStock}
                      {p.newStock !== p.oldStock && (
                        <Badge tone="amber" className="ml-1.5">
                          {p.newStock - p.oldStock}
                        </Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

function lineQty(l: ShippedLine) {
  if (l.qty === null) return "—";
  return `${l.qty} ${l.unit ?? ""}${l.per && l.per > 1 ? ` [${l.per}]` : ""}`.trim();
}

function unitsText(n: number, unit: string, per: number | null) {
  return per && n >= per ? `${n} ${unit} (${formatCartons(n, per)})` : `${n} ${unit}`;
}
