"use client";

import { useState, useTransition } from "react";
import { addSalePayment, removeSalePayment } from "@/app/actions/sales";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { Tx, useT } from "@/components/i18n";
import { btn, cx, inputCls } from "@/components/ui";
import { prettyDate } from "@/lib/dates";
import type { SalePaymentMethod } from "@/lib/db/schema";
import { aud, SALE_PAYMENT_METHOD } from "@/lib/money";

type Payment = { id: string; paidOn: string; amountCents: number; method: SalePaymentMethod; reference: string | null; notes: string | null; by: string | null; removed: boolean; /** Paid through Stripe: goes back by cancelling the order, not by removing it. */ online: boolean };

/** Money received for the order, and the form to record more while something is due. */
export function Payments({ orderId, payments, dueCents, today, canRemove }: { orderId: string; payments: Payment[]; dueCents: number; today: string; canRemove: boolean }) {
  const tr = useT();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, then?: () => void) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
      if (r.ok) then?.();
    });

  return (
    <>
      {payments.length > 0 && (
        <div className="pt-2">
          <p className="text-xs font-semibold text-slate-500">{tr("Payments received")}</p>
          <ul className="mt-1 divide-y divide-line">
            {payments.map((p) => (
              <li key={p.id} className={cx("flex items-start justify-between gap-3 py-1.5", p.removed && "text-slate-400")}>
                <span className="min-w-0">
                  <span className={cx("font-medium tabular-nums", p.removed && "line-through")}>{aud(p.amountCents)}</span>{" "}
                  <span className="text-slate-500">
                    · <Tx>{prettyDate(p.paidOn, { day: "numeric", month: "short", year: "numeric" })}</Tx> · {tr(SALE_PAYMENT_METHOD[p.method])}
                  </span>
                  {p.removed && <span className="ml-1 text-xs">({tr("removed")})</span>}
                  {(p.reference || p.notes || p.by) && <span className="block text-xs break-words text-slate-400">{[p.reference, p.notes, p.by].filter(Boolean).join(" · ")}</span>}
                </span>
                {canRemove && !p.removed && !p.online && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => confirm(tr("Remove this payment of {amount}? The order will owe that much again.", { amount: aud(p.amountCents) })) && run(() => removeSalePayment(p.id))}
                    className="shrink-0 text-xs text-red-600 hover:underline"
                  >
                    {tr("Remove")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* A new balance starts the form afresh, filled with what's left. */}
      {dueCents > 0 && <PaymentForm key={dueCents} dueCents={dueCents} today={today} pending={pending} onSave={(p) => run(() => addSalePayment(orderId, p))} />}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

/** Money received for one order; also used on its own (in a window) by the Invoices list. */
export function PaymentForm({ dueCents, today, pending, onSave, bare }: { dueCents: number; today: string; pending: boolean; onSave: (p: Parameters<typeof addSalePayment>[1]) => void; bare?: boolean }) {
  const tr = useT();
  const [amount, setAmount] = useState((dueCents / 100).toFixed(2));
  const [method, setMethod] = useState<SalePaymentMethod>("bank_transfer");
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const field = "block text-xs text-slate-500";
  return (
    <form
      className={cx("grid grid-cols-2 gap-2", !bare && "mt-3 border-t border-line pt-3")}
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ amount, method, paidOn, reference, notes });
      }}
    >
      {!bare && <p className="col-span-2 text-xs font-semibold text-slate-500">{tr("Record payment")}</p>}
      <label className={field}>
        {tr("Amount ({amount} due)", { amount: aud(dueCents) })}
        <input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={cx(inputCls, "mt-0.5")} />
      </label>
      <label className={field}>
        {tr("Date received")}
        <input required type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={cx(inputCls, "mt-0.5")} />
      </label>
      <label className={field}>
        {tr("Paid by")}
        <select value={method} onChange={(e) => setMethod(e.target.value as SalePaymentMethod)} className={cx(inputCls, "mt-0.5")}>
          {Object.entries(SALE_PAYMENT_METHOD).map(([k, label]) => (
            <option key={k} value={k}>
              {tr(label)}
            </option>
          ))}
        </select>
      </label>
      <label className={field}>
        {tr("Reference (optional)")}
        <input maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} className={cx(inputCls, "mt-0.5")} />
      </label>
      <label className={cx(field, "col-span-2")}>
        {tr("Note (optional)")}
        <input maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} className={cx(inputCls, "mt-0.5")} />
      </label>
      <button disabled={pending} className={btn("success", "md", "col-span-2 justify-center")}>
        {tr("Record payment")}
      </button>
    </form>
  );
}
