"use client";

import { FileText, Mail } from "lucide-react";
import { useState, useTransition } from "react";
import { emailSaleInvoice } from "@/app/actions/sales";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn } from "@/components/ui";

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
  issued: string | null;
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
        </div>
      )}
      <div className="space-y-0.5 text-slate-600">
        {p.issued && <p>{tr("Issued {date}", { date: p.issued })}</p>}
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
