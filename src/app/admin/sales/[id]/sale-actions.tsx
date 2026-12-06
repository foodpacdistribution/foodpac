"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { applyOrderCredit, cancelSale, confirmSale, deleteSales, markPaid, markSalesDelivered, moveSalesDay, sendBackOrder, setFulfilment, splitSale } from "@/app/actions/sales";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { btn, cx, inputCls } from "@/components/ui";
import type { PaymentMethod, PaymentStatus, SalesStatus } from "@/lib/db/schema";
import type { ShipStage } from "@/lib/money";
import { useT } from "@/components/i18n";

/** Pay (part of) this unpaid order with the customer's store credit. */
export function ApplyCredit({ id, maxCents }: { id: string; maxCents: number }) {
  const tr = useT();
  const [amount, setAmount] = useState((maxCents / 100).toFixed(2));
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" aria-label={tr("Store credit to use")} className={cx(inputCls, "w-28")} />
      <button
        disabled={pending}
        className={btn("secondary", "sm")}
        onClick={() =>
          start(async () => {
            const r = await applyOrderCredit(id, amount);
            setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
          })
        }
      >
        {tr("Use store credit")}
      </button>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}

/** Another delivery day for the order: the next one in one click, or a chosen date. */
export function MoveDay({ id, today, label }: { id: string; today: string; label?: string }) {
  const tr = useT();
  const [date, setDate] = useState("");
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const move = (to: string) =>
    start(async () => {
      const r = await moveSalesDay([id], to);
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
    });
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {label && <span className="w-full text-xs font-medium text-slate-500">{tr(label)}</span>}
      <button disabled={pending} onClick={() => move("next")} className={btn(label ? "secondary" : "primary", "sm")}>
        {tr("Next delivery day")}
      </button>
      <span className="w-36 shrink-0">
        <input type="date" aria-label={tr("Move to day")} min={today} value={date} onChange={(e) => setDate(e.target.value)} className={cx(inputCls, "h-8 py-0 text-xs")} />
      </span>
      <button disabled={pending || !date} onClick={() => move(date)} className={btn("secondary", "sm")}>
        {tr("Move")}
      </button>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}

/** Moves the goods still waiting for stock onto a new back order. */
export function SplitWaiting({ id }: { id: string }) {
  const tr = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  return (
    <>
      <button
        disabled={pending}
        className={btn("primary", "sm")}
        onClick={() =>
          confirm(tr("Split the goods waiting for stock onto a back order? This order's tax invoice then charges only what's in stock; the back order gets its own when it's sent.")) &&
          start(async () => {
            const r = await splitSale(id);
            setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
            if (r.ok) router.refresh();
          })
        }
      >
        {tr("Split onto a back order")}
      </button>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

/** Sends a back order: on the customer's next delivery day, or a chosen date. */
export function SendBackOrder({ id, today }: { id: string; today: string }) {
  const tr = useT();
  const [date, setDate] = useState("");
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const send = (to: string) =>
    start(async () => {
      const r = await sendBackOrder(id, to);
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
    });
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <button disabled={pending} onClick={() => send("next")} className={btn("primary", "sm")}>
        {tr("Send on the next delivery day")}
      </button>
      <span className="w-36 shrink-0">
        <input type="date" aria-label={tr("Delivery day")} min={today} value={date} onChange={(e) => setDate(e.target.value)} className={cx(inputCls, "h-8 py-0 text-xs")} />
      </span>
      <button disabled={pending || !date} onClick={() => send(date)} className={btn("secondary", "sm")}>
        {tr("Send")}
      </button>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}

export function SaleActions(p: { id: string; status: SalesStatus; paymentStatus: PaymentStatus; paymentMethod: PaymentMethod; recorded: boolean; ship: ShipStage; canCancel: boolean; isAdmin: boolean }) {
  const tr = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
    });

  return (
    <div className="flex flex-wrap gap-2">
      {p.status === "pending" && (
        <button disabled={pending} onClick={() => run(() => confirmSale(p.id))} className={btn("primary")}>
          {tr("Confirm order")}</button>
      )}
      {/* Shipping: not shipped → shipped → delivered. */}
      {p.status === "confirmed" && p.ship === "to_ship" && (
        <button disabled={pending} onClick={() => run(() => setFulfilment([p.id], "loaded"))} className={btn("primary")}>
          {tr("Mark shipped")}
        </button>
      )}
      {p.status === "confirmed" && p.ship !== "delivered" && (
        <button
          disabled={pending}
          onClick={() => confirm(tr("Mark this order delivered? It's recorded as delivered by the office, without a signature, and the customer isn't emailed.")) && run(() => markSalesDelivered([p.id]))}
          className={btn(p.ship === "to_ship" ? "secondary" : "primary")}
        >
          {tr("Mark delivered")}
        </button>
      )}
      {p.status === "confirmed" && p.ship === "shipped" && (
        <button disabled={pending} onClick={() => run(() => setFulfilment([p.id], "new"))} className={btn("ghost")}>
          {tr("Not shipped yet")}
        </button>
      )}
      {p.status !== "cancelled" && p.paymentMethod !== "card" && p.paymentStatus === "unpaid" && (
        <a href="#payment" className={btn("success")}>
          {tr("Record payment")}
        </a>
      )}
      {/* With payments on record, removing the wrong one is what makes it unpaid again. */}
      {p.status !== "cancelled" && p.paymentMethod !== "card" && p.paymentStatus === "paid" && !p.recorded && (
        <button disabled={pending} onClick={() => run(() => markPaid(p.id, false))} className={btn("ghost")}>
          {tr("Mark unpaid")}
        </button>
      )}
      {p.canCancel && (
        <button
          disabled={pending}
          onClick={() => confirm(tr("Cancel this order? Stock goes back on the shelf, the delivery is removed and card payments are refunded.")) && run(() => cancelSale(p.id))}
          className={btn("danger")}
        >
          {tr("Cancel order")}</button>
      )}
      {p.isAdmin && (
        <button
          disabled={pending}
          className={btn("ghost", "md", "text-red-600")}
          onClick={() => {
            if (!confirm(tr("Permanently delete this order?\n\nIts items, delivery and proof of delivery are removed and undelivered stock goes back on the shelf. Use it for test orders only."))) return;
            start(async () => {
              const r = await deleteSales([p.id]);
              if (r.ok) router.push("/admin/sales");
              else setToast({ id: Date.now(), text: r.error, tone: "warn" });
            });
          }}
        >
          {tr("Delete order")}</button>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}
