"use client";

import { Minus, Plus, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { requestReturn } from "@/app/actions/shop";
import { NO_SIGNAL } from "@/app/(site)/no-signal";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import { cx, Spinner } from "@/components/ui";
import { CUSTOMER_RETURN_REASON } from "@/lib/customer-return-labels";
import { aud } from "@/lib/money";

type Line = { id: string; name: string; sku: string; unit: string; returnable: number; unitCents: number; frozen: boolean };
const MIND = ["ordered_by_mistake", "no_longer_needed"];

/** Asking to send goods back: what, why, and how they'd like to be paid back. */
export function ReturnForm({ orderId, lines, mind, mindUntil, canRefund, original }: { orderId: string; lines: Line[]; mind: boolean; mindUntil: string; canRefund: boolean; original: string }) {
  const tr = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [to, setTo] = useState<"refund" | "credit">(canRefund ? "refund" : "credit");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [busy, start] = useTransition();
  const changed = MIND.includes(reason);
  const n = (l: Line) => (changed && l.frozen ? 0 : (qty[l.id] ?? 0));
  const value = lines.reduce((t, l) => t + n(l) * l.unitCents, 0);
  const send = () =>
    start(async () => {
      setError(null);
      const r = await requestReturn(orderId, { reason, resolution: to, notes, lines: lines.map((l) => ({ salesOrderItemId: l.id, qty: n(l) })) }).catch(() => ({ ok: false as const, error: NO_SIGNAL }));
      if (!r.ok) return setError(r.error);
      setOpen(false);
      setQty({});
      setToast({ id: Date.now(), tone: "ok", text: r.message ?? "Saved" });
      router.refresh();
    });
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-10 items-center gap-2 rounded-md bg-white px-4 text-sm font-semibold text-leaf-950 ring-1 ring-leaf-950/20 ring-inset hover:ring-leaf-950/40">
        <RotateCcw className="size-4" /> {tr("Return goods")}
      </button>
      <Modal open={open} onClose={() => !busy && setOpen(false)} title={tr("Return goods")} stayOpen={busy}>
        <div className="space-y-5">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold">{tr("Why is it coming back?")}</span>
            <select value={reason} onChange={(e) => setReason(e.target.value)} className="h-11 w-full rounded-lg border border-line bg-white px-3 text-sm">
              <option value="">{tr("Choose…")}</option>
              {Object.entries(CUSTOMER_RETURN_REASON).map(([k, v]) => (
                <option key={k} value={k} disabled={MIND.includes(k) && !mind}>
                  {tr(v)}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-slate-500">
              {mind ? tr("A change of mind is open until {day}, for unopened goods.", { day: tr(mindUntil) }) : tr("A change of mind was open until {day}.", { day: tr(mindUntil) })}
            </span>
          </label>
          <div>
            <p className="mb-1.5 text-sm font-semibold">{tr("What is coming back?")}</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {lines.map((l) => {
                const no = changed && l.frozen;
                return (
                  <li key={l.id} className={cx("flex items-center gap-3 px-3 py-2.5 text-sm", no && "opacity-50")}>
                    <span className="min-w-0 flex-1">
                      <span className="block leading-snug">{l.name}</span>
                      <span className="text-xs text-slate-500">
                        {no ? tr("Frozen goods can't come back for a change of mind.") : `${aud(l.unitCents)} / ${tr(l.unit)} · ${tr("up to {n}", { n: l.returnable })}`}
                      </span>
                    </span>
                    <span className="flex h-10 shrink-0 items-center rounded-md border border-line">
                      <button type="button" aria-label={tr("Less")} disabled={no || !n(l)} onClick={() => setQty({ ...qty, [l.id]: Math.max(0, n(l) - 1) })} className="grid size-10 place-items-center disabled:opacity-30">
                        <Minus className="size-3.5" />
                      </button>
                      <input
                        aria-label={tr("Quantity")}
                        inputMode="numeric"
                        disabled={no}
                        value={n(l)}
                        onChange={(e) => setQty({ ...qty, [l.id]: Math.min(l.returnable, Number(e.target.value.replace(/\D/g, "")) || 0) })}
                        className="w-9 bg-transparent text-center font-semibold tabular-nums outline-none"
                      />
                      <button type="button" aria-label={tr("More")} disabled={no || n(l) >= l.returnable} onClick={() => setQty({ ...qty, [l.id]: n(l) + 1 })} className="grid size-10 place-items-center disabled:opacity-30">
                        <Plus className="size-3.5" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <PayBack value={to === "refund" ? "original" : "credit"} onChange={(v) => setTo(v === "original" ? "refund" : "credit")} original={original} canRefund={canRefund} after={tr("once we've checked the goods in")} />
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold">{changed || !reason ? tr("Anything we should know (optional)") : tr("What's wrong with it?")}</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000} className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm" />
          </label>
          <FormError message={error} />
          <button type="button" disabled={busy || !reason || value <= 0} onClick={send} className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-leaf-800 font-semibold text-white disabled:opacity-50">
            {busy && <Spinner className="size-4" />} {value > 0 ? tr("Ask to return {amount}", { amount: aud(value) }) : tr("Ask to return")}
          </button>
          <p className="text-center text-xs text-slate-500">{tr("Please wait for our answer before sending anything back.")}</p>
        </div>
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

/** Back to how they paid, or store credit; with when each arrives. */
export function PayBack({ value, onChange, original, canRefund, after }: { value: "original" | "credit"; onChange: (v: "original" | "credit") => void; original: string; canRefund: boolean; after?: string }) {
  const tr = useT();
  const choices = [
    ...(canRefund ? [{ v: "original" as const, title: tr("Back to how you paid ({how})", { how: original }), text: after ? tr("Sent {when}. Banks usually take 5 to 10 business days to show it.", { when: after }) : tr("Sent straight away. Banks usually take 5 to 10 business days to show it.") }] : []),
    { v: "credit" as const, title: tr("Store credit"), text: after ? tr("Yours to spend {when}.", { when: after }) : tr("There at once, to spend on your next order.") },
  ];
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-semibold">{tr("How would you like to be paid back?")}</legend>
      <div className="space-y-2">
        {choices.map((c) => (
          <label key={c.v} className={cx("flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 text-sm", value === c.v ? "ring-2 ring-leaf-700 ring-inset" : "ring-1 ring-line ring-inset")}>
            <input type="radio" name="payback" checked={value === c.v} onChange={() => onChange(c.v)} className="mt-0.5 accent-leaf-700" />
            <span>
              <span className="block font-medium">{c.title}</span>
              <span className="block text-xs text-slate-500">{c.text}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
