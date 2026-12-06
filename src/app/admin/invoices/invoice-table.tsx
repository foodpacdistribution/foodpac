"use client";

import { Download, FileText, Printer, X } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, cx } from "@/components/ui";
import { MAX_PRINT, printInvoicesHref } from "@/lib/invoice-print";
import { aud } from "@/lib/money";

export type InvoiceRow = {
  id: string;
  number: string;
  emailed: boolean;
  customer: string;
  /** All of this customer's invoices; null when the list is already one customer's. */
  customerHref: string | null;
  issued: string;
  due: string;
  overdue: boolean;
  payment: { label: string; tone: "slate" | "green" | "amber" | "red" | "blue" | "violet" };
  totalCents: number;
  /** Still to pay, when it's less than the total (part paid or credit used). */
  toPayCents: number | null;
};

type Picked = Map<string, { number: string; totalCents: number }>;
const Pick = createContext<{ picked: Picked; setPicked: (f: (m: Picked) => Picked) => void; max: number } | null>(null);
const usePick = () => useContext(Pick)!;

/**
 * The ticked invoices, shared by the batch download button and the list. Ticks are kept across
 * pages; the page remounts this when the search changes, which clears them.
 */
export function InvoicePick({ max, children }: { max: number; children: React.ReactNode }) {
  const [picked, setPicked] = useState<Picked>(new Map());
  return <Pick.Provider value={{ picked, setPicked, max: Math.min(max, MAX_PRINT) }}>{children}</Pick.Provider>;
}

/** Downloads the ticked invoices: one PDF, or a zip of them. */
export function BatchDownload() {
  const tr = useT();
  const { picked, max } = usePick();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const ids = [...picked.keys()];
  const say = (text: string) => setToast({ id: Date.now(), text, tone: "warn" });
  const label = ids.length === 1 ? tr("Batch download (1 PDF)") : ids.length ? tr("Batch download ({n} PDFs)", { n: ids.length }) : tr("Batch download");
  return (
    <>
      {ids.length > 0 && ids.length <= max ? (
        // A plain link: the browser saves the zip (or the one PDF).
        <a href={`/admin/invoices/download?ids=${ids.join(",")}`} download className={btn("primary")}>
          <Download className="size-4" /> {label}
        </a>
      ) : (
        <button type="button" onClick={() => say(ids.length ? tr("Up to {n} at a time: untick some.", { n: max }) : tr("Tick the invoices to download first."))} className={btn("primary")}>
          <Download className="size-4" /> {label}
        </button>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

/** The Invoices list with tick boxes; inside InvoicePick. */
export function InvoiceTable({ rows }: { rows: InvoiceRow[] }) {
  const tr = useT();
  const { picked, setPicked, max } = usePick();
  const toggle = (r: InvoiceRow) =>
    setPicked((m) => {
      const next = new Map(m);
      if (next.has(r.id)) next.delete(r.id);
      else next.set(r.id, { number: r.number, totalCents: r.totalCents });
      return next;
    });
  const allHere = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const tickPage = (on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      for (const r of rows) {
        if (on) next.set(r.id, { number: r.number, totalCents: r.totalCents });
        else next.delete(r.id);
      }
      return next;
    });
  const ids = [...picked.keys()];
  const elsewhere = ids.filter((id) => !rows.some((r) => r.id === id)).length;
  const total = [...picked.values()].reduce((t, p) => t + p.totalCents, 0);
  const tooMany = ids.length > max;

  return (
    <>
      {ids.length > 0 && (
        <div className="sticky top-28 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3 py-2 text-sm backdrop-blur">
          <span className="font-medium text-blue-900">
            {tr("{n} selected", { n: ids.length })}
            {elsewhere > 0 && <span className="font-normal text-blue-700"> · {tr("{n} on other pages", { n: elsewhere })}</span>}
            <span className="font-normal text-blue-700"> · {aud(total)}</span>
          </span>
          {tooMany ? (
            <span className="text-xs text-amber-800">{tr("Up to {n} at a time: untick some.", { n: max })}</span>
          ) : (
            <a href={printInvoicesHref("ids", ids)} target="_blank" className={btn("secondary", "sm")}>
              <Printer className="size-3.5" /> {tr("Print selected ({n})", { n: ids.length })}
            </a>
          )}
          <button type="button" onClick={() => setPicked(() => new Map())} className={cx(btn("ghost", "sm"), "ml-auto")}>
            <X className="size-3.5" /> {tr("Clear")}
          </button>
        </div>
      )}

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[800px] text-sm">
          <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="w-10 px-3 py-2.5">
                <input type="checkbox" aria-label={tr("Select all on this page")} checked={allHere} onChange={(e) => tickPage(e.target.checked)} />
              </th>
              <th className="px-2 py-2.5 font-medium">{tr("Invoice")}</th>
              <th className="px-2 py-2.5 font-medium">{tr("Customer")}</th>
              <th className="px-2 py-2.5 font-medium">{tr("Issued")}</th>
              <th className="px-2 py-2.5 font-medium">{tr("Due")}</th>
              <th className="px-2 py-2.5 font-medium">{tr("Payment")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Total")}</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={cx("border-b border-line last:border-0 hover:bg-slate-50/60", picked.has(r.id) && "bg-blue-50/50")}>
                <td className="px-3 py-2.5">
                  <input type="checkbox" aria-label={tr("Select {number}", { number: r.number })} checked={picked.has(r.id)} onChange={() => toggle(r)} />
                </td>
                <td className="px-2 py-2.5 whitespace-nowrap">
                  <Link href={`/admin/sales/${r.id}/invoice`} className="font-semibold text-blue-700 hover:underline">
                    {r.number}
                  </Link>
                  {r.emailed && <span className="ml-1.5 text-[11px] text-slate-400">{tr("Emailed")}</span>}
                </td>
                <td className="px-2 py-2.5">
                  {r.customerHref ? (
                    <Link href={r.customerHref} title={tr("All of this customer's invoices")} className="hover:text-blue-700 hover:underline">
                      {r.customer}
                    </Link>
                  ) : (
                    r.customer
                  )}
                </td>
                <td className="px-2 py-2.5 whitespace-nowrap text-slate-600">{r.issued}</td>
                <td className={cx("px-2 py-2.5 whitespace-nowrap", r.overdue ? "font-medium text-red-700" : "text-slate-600")}>{r.due}</td>
                <td className="px-2 py-2.5">
                  <Badge tone={r.overdue ? "red" : r.payment.tone}>{tr(r.overdue ? "Overdue" : r.payment.label)}</Badge>
                </td>
                <td className="px-2 py-2.5 text-right font-medium whitespace-nowrap tabular-nums">
                  {aud(r.totalCents)}
                  {r.toPayCents !== null && <span className="block text-[11px] font-normal text-slate-500">{tr("{amount} to pay", { amount: aud(r.toPayCents) })}</span>}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <Link href={`/admin/sales/${r.id}/invoice`} className={btn("ghost", "sm")}>
                    <FileText className="size-3.5" /> {tr("View")}
                  </Link>
                  <a href={`/admin/invoices/download?id=${r.id}`} download className={btn("ghost", "sm")}>
                    <Download className="size-3.5" /> PDF
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
