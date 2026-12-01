"use client";

import { CreditCard, RotateCcw, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cancelMyOrder, payPendingOrder, reorder } from "@/app/actions/shop";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { Spinner } from "@/components/ui";
import { useT } from "@/components/i18n";
import { NO_SIGNAL } from "@/app/(site)/no-signal";
import { PayBack } from "./return-form";

/** `paid`: what cancelling would give back (paid online), and how it was paid. */
export function OrderActions({ id, canCancel, canPay, paid }: { id: string; canCancel: boolean; canPay: boolean; paid: { amount: string; how: string } | null }) {
  const tr = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [cancelling, setCancelling] = useState(false);
  const [to, setTo] = useState<"original" | "credit">("original");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, then?: () => void) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
      if (r.ok) then?.();
    });
  const btn = "inline-flex h-10 items-center gap-2 rounded-md px-4 text-sm font-semibold transition-colors disabled:opacity-50";
  return (
    <div className="flex flex-wrap gap-2">
      {canPay && (
        <button
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await payPendingOrder(id);
              // Our own payment page opens in place; Stripe's hosted page is another site.
              if (r.ok && r.data) {
                if (r.data.redirect.startsWith("/")) router.push(r.data.redirect);
                else window.location.href = r.data.redirect;
              }
              else if (!r.ok) setToast({ id: Date.now(), text: r.error, tone: "warn" });
            })
          }
          className={`${btn} bg-tomato text-white hover:bg-tomato-dark`}
        >
          <CreditCard className="size-4" /> {" "}{tr("Pay now")}</button>
      )}
      <button disabled={pending} onClick={() => run(() => reorder(id), () => router.push("/cart"))} className={`${btn} bg-leaf-700 text-white hover:bg-leaf-800`}>
        {pending ? <Spinner className="size-3.5" /> : <RotateCcw className="size-4" />} {" "}{tr("Buy again")}</button>
      {canCancel && (
        <button
          disabled={pending}
          onClick={() => {
            setError(null);
            setCancelling(true);
          }}
          className={`${btn} border border-red-200 bg-white text-red-700 hover:bg-red-50`}
        >
          <XCircle className="size-4" /> {" "}{tr("Cancel order")}</button>
      )}
      <Modal open={cancelling} onClose={() => !pending && setCancelling(false)} title={tr("Cancel this order?")} stayOpen={pending}>
        <div className="space-y-5">
          {paid ? (
            <>
              <p className="text-sm">{tr("You'll get {amount} back.", { amount: paid.amount })}</p>
              <PayBack value={to} onChange={setTo} original={paid.how} canRefund />
            </>
          ) : (
            <p className="text-sm">{tr("The goods go back on the shelf. You can order again at any time.")}</p>
          )}
          <FormError message={error} />
          <div className="flex gap-2">
            <button type="button" disabled={pending} onClick={() => setCancelling(false)} className="h-11 flex-1 rounded-md text-sm font-semibold ring-1 ring-leaf-950/20 ring-inset">
              {tr("Keep the order")}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await cancelMyOrder(id, to).catch(() => ({ ok: false as const, error: NO_SIGNAL }));
                  if (!r.ok) return setError(r.error);
                  setCancelling(false);
                  setToast({ id: Date.now(), text: r.message ?? "Done", tone: "ok" });
                })
              }
              className="flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-red-700 text-sm font-semibold text-white disabled:opacity-60"
            >
              {pending && <Spinner className="size-4" />} {tr("Cancel order")}
            </button>
          </div>
        </div>
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}
