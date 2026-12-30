"use client";

import { useRouter } from "next/navigation";
import { Scissors } from "lucide-react";
import { useState, useTransition } from "react";
import { applyOrderCredit, cancelSale, confirmSale, deleteSales, markPaid, markSalesDelivered, moveSalesDay, sendBackOrder, setFulfilment, splitSale, cancelBackOrder } from "@/app/actions/sales";
import { Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { aud } from "@/lib/money";
import { btn, cx, inputCls } from "@/components/ui";
import type { PaymentStatus, SalesStatus } from "@/lib/db/schema";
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

export type SplitLine = { id: string; name: string; sku: string; qty: number; unit: string; waiting: number; unitPriceCents: number };

/**
 * Splits an order by hand: tick the goods that can't go now (and how many), and they move to a
 * back order with their own invoice later. Money already received that this order no longer needs
 * moves with them.
 */
export function SplitInvoice({ id, lines, paid, big }: { id: string; lines: SplitLine[]; paid: boolean; big?: boolean }) {
  const tr = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // Ticked lines and how many of each; a line waiting for stock starts ticked with what's waiting.
  const fresh = () => new Map(lines.filter((l) => l.waiting > 0).map((l) => [l.id, String(l.waiting)]));
  const [picked, setPicked] = useState<Map<string, string>>(fresh);
  const qtyOf = (l: SplitLine) => Math.min(l.qty, Math.max(0, Math.floor(Number(picked.get(l.id)) || 0)));
  const chosen = lines.filter((l) => picked.has(l.id) && qtyOf(l) > 0);
  const everything = lines.every((l) => picked.has(l.id) && qtyOf(l) >= l.qty);
  const value = chosen.reduce((t, l) => t + qtyOf(l) * l.unitPriceCents, 0);
  const set = (l: SplitLine, v: string | null) =>
    setPicked((m) => {
      const next = new Map(m);
      if (v === null) next.delete(l.id);
      else next.set(l.id, v);
      return next;
    });
  const submit = () =>
    start(async () => {
      const r = await splitSale(
        id,
        chosen.map((l) => ({ itemId: l.id, qty: qtyOf(l) })),
      );
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
      if (r.ok) {
        setOpen(false);
        router.refresh();
      }
    });
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setPicked(fresh());
          setOpen(true);
        }}
        title={tr("Something can't go now? Split it onto a back order with its own invoice.")}
        className={btn("secondary", big ? "md" : "sm")}
      >
        <Scissors className="size-4" /> {tr("Split order")}
      </button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title={tr("Split order")} wide stayOpen={pending}>
        <p className="text-sm text-slate-600">
          {tr("Tick the goods that can't go now. They move to a new back order that waits for stock and gets its own invoice when it's sent; this order's invoice then charges only the rest.")}
          {paid && <> {tr("What's been paid for them moves to the back order too.")}</>}
        </p>
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
          {lines.map((l) => {
            const on = picked.has(l.id);
            return (
              <li key={l.id} className={cx("flex flex-wrap items-center gap-3 px-3 py-2 text-sm", on && "bg-amber-50/60")}>
                <label className="flex min-w-0 flex-1 items-start gap-2.5">
                  <input type="checkbox" className="mt-1" checked={on} onChange={(e) => set(l, e.target.checked ? String(l.waiting || l.qty) : null)} />
                  <span className="min-w-0">
                    <span className="block font-medium break-words">{l.name}</span>
                    <span className="block text-xs text-slate-500">
                      {l.sku} · {tr("{n} on the order", { n: `${l.qty} ${l.unit}` })}
                      {l.waiting > 0 && <span className="text-amber-700"> · {tr("{n} waiting for stock", { n: l.waiting })}</span>}
                    </span>
                  </span>
                </label>
                {on && (
                  <label className="flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-slate-500">
                    {tr("Split off")}
                    <input type="number" min={1} max={l.qty} step={1} value={picked.get(l.id)} onChange={(e) => set(l, e.target.value)} className={cx(inputCls, "h-8 w-20 py-0 text-right")} />
                    <span>/ {l.qty}</span>
                  </label>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs text-slate-500">{tr("Ticked goods this order was holding aren't on the shelf: they come off the stock count (recorded in the stock history), and the back order waits for new stock.")}</p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {everything ? (
            <span className="mr-auto text-xs text-amber-800">{tr("That's everything on the order: nothing would be left to send.")}</span>
          ) : (
            chosen.length > 0 && <span className="mr-auto text-sm text-slate-600">{tr("{n} lines · about {amount} ex GST to the back order", { n: chosen.length, amount: aud(value) })}</span>
          )}
          <button type="button" disabled={pending} onClick={() => setOpen(false)} className={btn("ghost")}>
            {tr("Cancel")}
          </button>
          <button type="button" disabled={pending || !chosen.length || everything} onClick={submit} className={btn("primary")}>
            {tr("Split off to a back order")}
          </button>
        </div>
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

/**
 * A back order whose goods are in: staff check with the customer first. They want it: send it (on
 * their next delivery day or a chosen date). They don't: cancel it, paid money to store credit.
 */
export function SendBackOrder({ id, today, customer, canSend, paidCents }: { id: string; today: string; customer: string; canSend: boolean; paidCents: number }) {
  const tr = useT();
  const [date, setDate] = useState("");
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
    });
  const send = (to: string) => confirm(tr("Has {customer} confirmed they still want these goods? Sending issues the tax invoice and books the delivery.", { customer })) && run(() => sendBackOrder(id, to));
  const decline = () =>
    confirm(
      paidCents > 0
        ? tr("{customer} doesn't want them? The back order is cancelled and the {amount} paid for it goes to their store credit.", { customer, amount: aud(paidCents) })
        : tr("{customer} doesn't want them? The back order is cancelled.", { customer }),
    ) && run(() => cancelBackOrder(id));
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {canSend && (
        <>
          <button disabled={pending} onClick={() => send("next")} className={btn("primary", "sm")}>
            {tr("Customer wants it: send on the next delivery day")}
          </button>
          <span className="w-36 shrink-0">
            <input type="date" aria-label={tr("Delivery day")} min={today} value={date} onChange={(e) => setDate(e.target.value)} className={cx(inputCls, "h-8 py-0 text-xs")} />
          </span>
          <button disabled={pending || !date} onClick={() => send(date)} className={btn("secondary", "sm")}>
            {tr("Send")}
          </button>
        </>
      )}
      <button disabled={pending} onClick={decline} className={btn("ghost", "sm", "text-red-700")}>
        {tr("Customer doesn't want it")}
      </button>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}

export function SaleActions(p: { id: string; status: SalesStatus; paymentStatus: PaymentStatus; /** Paid by card, or going to be: `awaitingCard` while Stripe still has to take it. */ card: boolean; awaitingCard: boolean; recorded: boolean; ship: ShipStage; canCancel: boolean; isAdmin: boolean; pickup?: boolean }) {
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
      {/* Shipping: not shipped → shipped → delivered. A pickup goes straight to collected. */}
      {p.status === "confirmed" && p.ship === "to_ship" && !p.pickup && (
        <button disabled={pending} onClick={() => run(() => setFulfilment([p.id], "loaded"))} className={btn("primary")}>
          {tr("Mark shipped")}
        </button>
      )}
      {p.status === "confirmed" && p.ship !== "delivered" && (
        <button
          disabled={pending}
          onClick={() =>
            confirm(tr(p.pickup ? "Mark this order collected? Do it once the customer has picked it up from the warehouse." : "Mark this order delivered? It's recorded as delivered by the office, without a signature, and the customer isn't emailed.")) &&
            run(() => markSalesDelivered([p.id]))
          }
          className={btn(p.ship === "to_ship" && !p.pickup ? "secondary" : "primary")}
        >
          {tr(p.pickup ? "Mark collected" : "Mark delivered")}
        </button>
      )}
      {p.status === "confirmed" && p.ship === "shipped" && (
        <button disabled={pending} onClick={() => run(() => setFulfilment([p.id], "new"))} className={btn("ghost")}>
          {tr("Not shipped yet")}
        </button>
      )}
      {p.status !== "cancelled" && !p.awaitingCard && p.paymentStatus === "unpaid" && (
        <a href="#payment" className={btn("success")}>
          {tr("Record payment")}
        </a>
      )}
      {/* With payments on record, removing the wrong one is what makes it unpaid again. */}
      {p.status !== "cancelled" && !p.card && p.paymentStatus === "paid" && !p.recorded && (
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
