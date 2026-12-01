"use client";

import { CheckCircle2, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { resendRefund } from "@/app/actions/sales";
import { useT } from "@/components/i18n";
import { btn, cx, Spinner } from "@/components/ui";

/** Money sent back through Stripe, or that still has to be. */
export function RefundRow({ orderId, refund, canSend }: { orderId: string; refund: { id: string; amount: string; status: "pending" | "sent" | "failed"; when: string | null; error: string | null; reference: string | null }; canSend: boolean }) {
  const tr = useT();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const sent = refund.status === "sent";
  return (
    <div className={cx("my-2 rounded-lg px-3 py-2 text-sm", sent ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800")}>
      <p className="flex items-center gap-2 font-medium">
        {sent ? <CheckCircle2 className="size-4 shrink-0" /> : <TriangleAlert className="size-4 shrink-0" />}
        {sent ? tr("Refunded {amount} to how they paid", { amount: refund.amount }) : tr("{amount} still to be refunded", { amount: refund.amount })}
      </p>
      {sent ? (
        <p className="mt-0.5 truncate text-xs opacity-75">
          {refund.when}
          {refund.reference && ` · ${refund.reference}`}
        </p>
      ) : (
        <>
          {(error ?? refund.error) && <p className="mt-1 text-xs">{tr(error ?? refund.error ?? "")}</p>}
          {canSend && (
            <button
              type="button"
              disabled={busy}
              className={btn("danger", "sm", "mt-2")}
              onClick={() =>
                start(async () => {
                  setError(null);
                  const r = await resendRefund(orderId, refund.id);
                  if (!r.ok) setError(r.error);
                  router.refresh();
                })
              }
            >
              {busy && <Spinner className="size-3.5" />} {tr("Send the refund again")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
