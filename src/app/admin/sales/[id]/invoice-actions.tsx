"use client";

import { CalendarDays, FileText, Mail } from "lucide-react";
import { useState, useTransition } from "react";
import { emailSaleInvoice, setInvoiceDate } from "@/app/actions/sales";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, cx, inputCls } from "@/components/ui";
import { prettyDate } from "@/lib/dates";

/**
 * The order's tax invoice: issued when the order is confirmed, still changed by editing the order,
 * and only sent to the customer when staff email it (once the goods have gone out and it's right).
 */
export function InvoiceActions(p: {
  id: string;
  number: string;
  /** The order is confirmed, so its tax invoice has been issued. */
  confirmed: boolean;
  /** A back order: its tax invoice is issued when it's sent. */
  backOrder?: boolean;
  /** The date on the tax invoice ("YYYY-MM-DD"), once there is one. */
  invoiceDate: string | null;
  /** Staff chose it; otherwise it's the order day. */
  dateSet: boolean;
  /** How much of it has reached the customer (tax invoices). */
  delivery?: { label: string; tone: "green" | "amber" | "slate" } | null;
  /** Last changed after it was issued, if it has been. */
  changed: string | null;
  /** Changed after it was last emailed. */
  changedSinceEmail: boolean;
  sentAt: string | null;
  sentTo: string | null;
  /** Where the email would go, or null if the customer has no address. */
  emailTo: string | null;
  emailEnabled: boolean;
}) {
  const tr = useT();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(p.invoiceDate ?? "");
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>, then?: () => void) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
      if (r.ok) then?.();
    });
  const long = (d: string) => tr(prettyDate(d, { day: "numeric", month: "short", year: "numeric" }));
  const canEmail = p.confirmed && p.emailEnabled && !!p.emailTo;
  const emailHint = !p.confirmed
    ? p.backOrder
      ? tr("A back order's tax invoice is issued when it's sent out.")
      : tr("The tax invoice is issued once the order is confirmed.")
    : !p.emailEnabled
      ? tr("Email isn't set up yet, so invoices can't be emailed. Print it or save it as a PDF instead.")
      : !p.emailTo
        ? tr("This customer has no email address. Add an accounts email on their customer page.")
        : null;

  return (
    <div className="space-y-2 p-4 text-sm">
      {p.confirmed && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="green">{tr("Tax invoice")}</Badge>
          {p.sentAt ? <Badge tone="blue">{tr("Emailed")}</Badge> : <Badge tone="slate">{tr("Not emailed yet")}</Badge>}
          {p.delivery && <Badge tone={p.delivery.tone}>{tr(p.delivery.label)}</Badge>}
        </div>
      )}
      <div className="space-y-0.5 text-slate-600">
        {p.invoiceDate &&
          (editing ? (
            <form
              className="flex flex-wrap items-center gap-1.5 py-1"
              onSubmit={(e) => {
                e.preventDefault();
                run(
                  () => setInvoiceDate(p.id, date),
                  () => setEditing(false),
                );
              }}
            >
              <label className="sr-only" htmlFor="invoice-date">
                {tr("Invoice date")}
              </label>
              <input id="invoice-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={cx(inputCls, "w-auto py-1")} />
              <button disabled={pending} className={btn("primary", "sm")}>
                {tr("Save")}
              </button>
              {p.dateSet && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => setInvoiceDate(p.id, null),
                      () => setEditing(false),
                    )
                  }
                  className={btn("ghost", "sm")}
                >
                  {tr("Use the order date")}
                </button>
              )}
              <button type="button" onClick={() => setEditing(false)} className={btn("ghost", "sm")}>
                {tr("Cancel")}
              </button>
            </form>
          ) : (
            <p className="flex flex-wrap items-center gap-x-2">
              <span>
                {tr("Invoice date {date}", { date: long(p.invoiceDate) })}
                {!p.dateSet && <span className="text-slate-400"> · {tr("the order date")}</span>}
              </span>
              <button
                type="button"
                onClick={() => {
                  setDate(p.invoiceDate ?? "");
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
              >
                <CalendarDays className="size-3.5" /> {tr("Change")}
              </button>
            </p>
          ))}
        {p.changed && <p>{tr("Changed {date}", { date: p.changed })}</p>}
        {p.sentAt && p.sentTo && <p>{tr("Emailed {date} to {to}", { date: p.sentAt, to: p.sentTo })}</p>}
        {p.changedSinceEmail && <p className="text-amber-700">{tr("Changed since it was emailed: email it again so the customer has the right one.")}</p>}
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        <Link href={`/admin/sales/${p.id}/invoice`} className={btn("secondary", "sm")}>
          <FileText className="size-3.5" /> {p.confirmed ? tr("Tax invoice") : p.backOrder ? tr("View back order") : tr("View order")}
        </Link>
        {canEmail && (
          <button
            disabled={pending}
            onClick={() =>
              confirm(tr("Email invoice {number} and a statement of account to {to}?", { number: p.number, to: p.emailTo! })) &&
              start(async () => {
                const r = await emailSaleInvoice(p.id);
                setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Done") : r.error, tone: r.ok ? "ok" : "warn" });
              })
            }
            className={btn(p.sentAt ? "secondary" : "primary", "sm")}
          >
            <Mail className="size-3.5" /> {p.sentAt ? tr("Email again") : tr("Email invoice")}
          </button>
        )}
      </div>
      {emailHint && <p className="text-xs text-slate-500">{emailHint}</p>}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}
