"use client";

import { BadgeDollarSign, CircleCheck, Download, FileText, Printer, X } from "lucide-react";
import { createContext, useContext, useState, useTransition } from "react";
import { markManyPaid, addSalePayment } from "@/app/actions/sales";
import { PaymentForm } from "@/app/admin/sales/[id]/payments";
import { Modal, Toast, type ToastMessage } from "@/components/client-ui";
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
  /** How much has reached the customer; `still` names the back orders still to come. */
  delivery: { label: string; tone: "slate" | "green" | "amber"; still: string };
  totalCents: number;
  /** Received so far: payments and store credit (all of it once paid). */
  paidCents: number;
  /** Still to pay; 0 once paid. */
  dueCents: number;
  /** Money can be recorded against it here (not a card order, something still due). */
  canPay: boolean;
};

type Picked = Map<string, { number: string; totalCents: number; canPay: boolean }>;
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
export function InvoiceTable({ rows, today }: { rows: InvoiceRow[]; today: string }) {
  const tr = useT();
  const { picked, setPicked, max } = usePick();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [paying, setPaying] = useState<InvoiceRow | null>(null);
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, then: () => void) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
      if (r.ok) then();
    });
  const pick = (r: InvoiceRow) => ({ number: r.number, totalCents: r.totalCents, canPay: r.canPay });
  const toggle = (r: InvoiceRow) =>
    setPicked((m) => {
      const next = new Map(m);
      if (next.has(r.id)) next.delete(r.id);
      else next.set(r.id, pick(r));
      return next;
    });
  const allHere = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const tickPage = (on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      for (const r of rows) {
        if (on) next.set(r.id, pick(r));
        else next.delete(r.id);
      }
      return next;
    });
  const ids = [...picked.keys()];
  const elsewhere = ids.filter((id) => !rows.some((r) => r.id === id)).length;
  const total = [...picked.values()].reduce((t, p) => t + p.totalCents, 0);
  const tooMany = ids.length > max;
  const payable = ids.filter((id) => picked.get(id)?.canPay);
  const markPaid = () => {
    if (!confirm(tr("Mark {n} invoices as paid in full? Each gets a bank transfer payment of what's due, dated today.", { n: payable.length }))) return;
    run(
      () => markManyPaid(payable),
      () => setPicked(() => new Map()),
    );
  };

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
          {payable.length > 0 && (
            <button type="button" disabled={pending} onClick={markPaid} className={btn("success", "sm")}>
              <CircleCheck className="size-3.5" /> {tr("Mark paid ({n})", { n: payable.length })}
            </button>
          )}
          <button type="button" onClick={() => setPicked(() => new Map())} className={cx(btn("ghost", "sm"), "ml-auto")}>
            <X className="size-3.5" /> {tr("Clear")}
          </button>
        </div>
      )}

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[1000px] text-sm">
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
              <th className="px-2 py-2.5 font-medium">{tr("Delivery")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Total")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Paid")}</th>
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
                <td className="px-2 py-2.5">
                  <Badge tone={r.delivery.tone}>{tr(r.delivery.label)}</Badge>
                  {r.delivery.still && <span className="block text-[11px] whitespace-nowrap text-slate-500">{tr("Still to send: {numbers}", { numbers: r.delivery.still })}</span>}
                </td>
                <td className="px-2 py-2.5 text-right font-medium whitespace-nowrap tabular-nums">
                  {aud(r.totalCents)}
                </td>
                <td className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums">
                  <span className={cx("font-medium", r.dueCents === 0 ? "text-emerald-700" : r.paidCents > 0 ? "text-slate-900" : "text-slate-400")}>{aud(r.paidCents)}</span>
                  {r.dueCents > 0 && r.paidCents > 0 && <span className="block text-[11px] text-slate-500">{tr("{amount} to pay", { amount: aud(r.dueCents) })}</span>}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  {r.canPay && (
                    <button type="button" onClick={() => setPaying(r)} className={cx(btn("ghost", "sm"), "text-emerald-700")}>
                      <BadgeDollarSign className="size-3.5" /> {tr("Record payment")}
                    </button>
                  )}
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

      <Modal open={!!paying} onClose={() => !pending && setPaying(null)} title={paying ? tr("Record payment · {number}", { number: paying.number }) : ""} stayOpen={pending}>
        {paying && (
          <>
            <p className="mb-3 text-sm text-slate-600">
              {paying.customer} · {tr("Total")} {aud(paying.totalCents)}
              {paying.paidCents > 0 && <> · {tr("Paid")} {aud(paying.paidCents)}</>}
            </p>
            <PaymentForm
              bare
              dueCents={paying.dueCents}
              today={today}
              pending={pending}
              onSave={(p) =>
                run(
                  () => addSalePayment(paying.id, p),
                  () => setPaying(null),
                )
              }
            />
          </>
        )}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}
