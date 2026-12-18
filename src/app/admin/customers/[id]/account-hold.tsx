"use client";

import { Lock, LockOpen, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "@/components/link";
import { useState, useTransition } from "react";
import { lockCustomer, unlockCustomer } from "@/app/actions/customers";
import { FormError, KeptForm, Modal, SubmitButton, Toast, type ToastMessage, useKeptForm } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import { btn, Field, inputCls } from "@/components/ui";
import type { ActionResult } from "@/lib/action";
import { aud } from "@/lib/money";

/**
 * At the top of a customer's page: that the account is locked (with Unlock), or that they owe too
 * much (with Lock). Only the office locks and unlocks; sales staff see the same without the buttons.
 */
export function AccountHold({
  customerId,
  name,
  canLock,
  held,
  overLimitCents,
  overdueCents,
  openShops,
}: {
  customerId: string;
  name: string;
  canLock: boolean;
  held: { when: string; reason: string | null; by: string | null } | null;
  /** How far they're over their credit limit (0 = not over, or no limit). */
  overLimitCents: number;
  overdueCents: number;
  /** The same owner's other shops that aren't locked. */
  openShops: { id: string; name: string; code: string }[];
}) {
  const tr = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const owing = [overLimitCents > 0 && tr("{amount} over the credit limit", { amount: aud(overLimitCents) }), overdueCents > 0 && tr("{amount} overdue", { amount: aud(overdueCents) })].filter(Boolean).join(" · ");
  const [state, form] = useKeptForm(async (prev: ActionResult<unknown> | undefined, fd: FormData) => {
    const r = await lockCustomer(prev, fd);
    if (r.ok) {
      setOpen(false);
      setToast({ id: Date.now(), tone: "ok", text: r.message ?? "" });
      router.refresh();
    }
    return r;
  });
  const unlock = () => {
    if (!confirm(tr("Unlock {name}? They can order again and their orders can ship.", { name }))) return;
    start(async () => {
      const r = await unlockCustomer(customerId);
      setToast({ id: Date.now(), tone: r.ok ? "ok" : "warn", text: r.ok ? (r.message ?? "") : r.error });
      router.refresh();
    });
  };

  return (
    <>
      {held ? (
        <div role="status" className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <Lock className="size-5 shrink-0 text-red-600" />
          <div className="min-w-0 flex-1">
            <p>
              <b>{tr("Account locked")}</b> {tr("No new orders, and nothing ships until it's unlocked.")}
            </p>
            <p className="text-xs text-red-800/80">
              {[held.reason, owing || tr("Nothing overdue or over the limit now"), held.by ? tr("Locked {when} by {name}", { when: held.when, name: held.by }) : tr("Locked {when}", { when: held.when })].filter(Boolean).join(" · ")}
            </p>
            {openShops.length > 0 && (
              <p className="mt-1 text-xs text-red-800/80">
                {tr("The owner's other shops can still order:")}{" "}
                {openShops.map((x, i) => (
                  <span key={x.id}>
                    {i > 0 && ", "}
                    <Link href={`/admin/customers/${x.id}`} className="font-medium underline">{`${x.name} (${x.code})`}</Link>
                  </span>
                ))}
              </p>
            )}
          </div>
          {canLock && (
            <button type="button" className={btn("secondary", "sm")} disabled={pending} onClick={unlock}>
              <LockOpen className="size-3.5" /> {tr("Unlock account")}
            </button>
          )}
        </div>
      ) : owing ? (
        <div role="status" className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <TriangleAlert className="size-5 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1">
            <b>{tr("Owes too much")}</b> {owing}
          </p>
          {canLock && (
            <button type="button" className={btn("secondary", "sm")} onClick={() => setOpen(true)}>
              <Lock className="size-3.5" /> {tr("Lock account")}
            </button>
          )}
        </div>
      ) : canLock ? (
        <div className="mb-5 flex justify-end">
          <button type="button" className={btn("ghost", "sm")} onClick={() => setOpen(true)}>
            <Lock className="size-3.5" /> {tr("Lock account")}
          </button>
        </div>
      ) : null}
      <Modal open={open} onClose={() => setOpen(false)} title={tr("Lock {name}", { name })}>
        <KeptForm form={form} className="space-y-3">
          <input type="hidden" name="id" value={customerId} />
          <p className="text-sm text-slate-600">
            {tr("They can still sign in, see their invoices and pay, but can't place or change orders. Staff can't order for them, and their orders can't be shipped. Orders already with a driver carry on.")}
          </p>
          <Field label="Reason (optional)" hint="Only staff see this. The customer is asked to contact you.">
            <input name="reason" maxLength={300} className={inputCls} />
          </Field>
          {openShops.length > 0 && (
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" name="otherShops" className="mt-0.5" />
              <span>
                {tr("Also lock the owner's other shops")}
                <span className="block text-xs text-slate-500">{openShops.map((x) => `${x.name} (${x.code})`).join(", ")}</span>
              </span>
            </label>
          )}
          <FormError message={state && !state.ok ? state.error : null} />
          <SubmitButton>{tr("Lock account")}</SubmitButton>
        </KeptForm>
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}
