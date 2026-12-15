"use client";

import { ArrowLeft, FilePen, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { deleteOrderDraft } from "@/app/actions/order-drafts";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { btn, Card, EmptyState, PageHeader } from "@/components/ui";
import { prettyDate } from "@/lib/dates";
import { aud } from "@/lib/money";

type Draft = { customerId: string; customer: string; code: string; products: number; goodsCents: number; deliveryDate: string; savedBy: string | null; savedOn: string; savedAt: string };

export function DraftsClient({ drafts }: { drafts: Draft[] }) {
  const tr = useT();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const remove = (d: Draft) =>
    confirm(tr("Throw away the draft for {name}?", { name: d.customer })) &&
    start(async () => {
      const r = await deleteOrderDraft(d.customerId);
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Deleted") : (r.error ?? "Something went wrong"), tone: r.ok ? "ok" : "warn" });
    });

  return (
    <>
      <Link href="/admin/sales" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" /> {tr("Sales")}
      </Link>
      <PageHeader title={tr("Draft orders")} subtitle={tr("Orders saved part-way through. Carry on to finish and place one; it leaves this list once placed.")} />
      {drafts.length === 0 ? (
        <Card>
          <EmptyState icon={FilePen} title={tr("No drafts")}>
            {tr("On a new order, “Save as draft” keeps it here to finish later.")}
          </EmptyState>
        </Card>
      ) : (
        <Card className="divide-y divide-line">
          {drafts.map((d) => (
            <div key={d.customerId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">
                  {d.customer} <span className="font-mono text-xs font-normal text-slate-400">{d.code}</span>
                </p>
                <p className="text-xs text-slate-500">
                  {tr(d.products === 1 ? "{n} product" : "{n} products", { n: d.products })} · {aud(d.goodsCents)} {tr("ex GST")}
                  {d.deliveryDate && <> · {tr("Delivery {date}", { date: tr(prettyDate(d.deliveryDate, { weekday: "short", day: "numeric", month: "short" })) })}</>}
                </p>
                <p className="text-[11px] text-slate-400">
                  {tr("Saved {when}", { when: `${tr(prettyDate(d.savedOn, { day: "numeric", month: "short" }))} ${tr(d.savedAt)}` })}
                  {d.savedBy && ` · ${d.savedBy}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Link href={`/admin/sales/new?customer=${d.customerId}`} className={btn("primary", "sm")}>
                  {tr("Carry on")}
                </Link>
                <button disabled={pending} onClick={() => remove(d)} aria-label={tr("Delete")} className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")}>
                  <Trash2 className="size-4" />
                </button>
              </div>
            </div>
          ))}
        </Card>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}
