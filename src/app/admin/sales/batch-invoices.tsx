"use client";

import { Mail, X } from "lucide-react";
import { useState } from "react";
import { emailMany } from "@/app/actions/sales";
import { useT } from "@/components/i18n";
import { btn, Spinner } from "@/components/ui";
import type { InvoiceStatus, SalesStatus } from "@/lib/db/schema";

type Row = { id: string; number: string; status: SalesStatus; invoiceStatus: InvoiceStatus; emailed: boolean };

export type BatchReport = { emailed: number; failed: { number: string; reason: string }[] };

/** Invoices sent per request (the server takes at most this many). */
const EMAILS_PER_CALL = 5;

/** Emails the ticked orders' tax invoices that haven't been emailed yet, each with a PDF and the customer's statement. */
export function BatchInvoices({ rows, emailEnabled, onDone, onResult }: { rows: Row[]; emailEnabled: boolean; onDone: () => void; onResult: (r: BatchReport) => void }) {
  const tr = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const toEmail = rows.filter((r) => r.status === "confirmed" && r.invoiceStatus === "final" && !r.emailed);
  const skipped = rows.length - toEmail.length;

  async function go() {
    const lines = [
      tr("{n} invoices will be emailed to the customers, each with a PDF and their statement.", { n: toEmail.length }),
      ...(skipped ? [tr("{n} others are left out (already emailed, cancelled or not confirmed).", { n: skipped })] : []),
    ];
    if (!confirm(lines.join("\n\n"))) return;
    const report: BatchReport = { emailed: 0, failed: [] };
    try {
      for (let i = 0; i < toEmail.length; i += EMAILS_PER_CALL) {
        setBusy(tr("Emailing {i} of {n}…", { i: i + 1, n: toEmail.length }));
        const some = toEmail.slice(i, i + EMAILS_PER_CALL);
        const r = await emailMany(some.map((x) => x.id));
        if (!r.ok) report.failed.push(...some.map((x) => ({ number: x.number, reason: r.error })));
        else if (r.data) {
          report.emailed += r.data.done;
          report.failed.push(...r.data.failed);
        }
      }
      onDone();
    } catch {
      // The connection dropped part way: what was done stays done, and trying again skips it.
      report.failed.push({ number: "—", reason: tr("The connection dropped. Reload the page and run it again: invoices already emailed are skipped.") });
    } finally {
      setBusy(null);
      onResult(report);
    }
  }

  if (busy)
    return (
      <span role="status" className="inline-flex items-center gap-1.5 px-2 text-xs font-medium text-blue-900">
        <Spinner /> {busy}
      </span>
    );
  if (!emailEnabled || !toEmail.length) return null;
  return (
    <button type="button" onClick={go} className={btn("secondary", "sm")}>
      <Mail className="size-3.5" /> {tr("Email invoices ({n})", { n: toEmail.length })}
    </button>
  );
}

/** What a batch did, staying until closed: which orders didn't go through and why. */
export function BatchReportCard({ report, onClose }: { report: BatchReport; onClose: () => void }) {
  const tr = useT();
  const bad = report.failed.length > 0;
  return (
    <div role="status" className={`mb-3 rounded-xl border px-3.5 py-2.5 text-sm ${bad ? "border-amber-200 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="font-semibold">
          {[
            report.emailed > 0 && tr("{n} invoices emailed", { n: report.emailed }),
            bad && tr("{n} didn't go through", { n: report.failed.length }),
          ]
            .filter(Boolean)
            .join(" · ") || tr("Nothing to do")}
        </p>
        <button type="button" onClick={onClose} aria-label={tr("Close")} className="shrink-0 opacity-60 hover:opacity-100">
          <X className="size-4" />
        </button>
      </div>
      {bad && (
        <ul className="mt-1.5 space-y-0.5 text-xs">
          {report.failed.map((f, i) => (
            <li key={i}>
              <b>{f.number}</b> · {tr("not emailed")}: {tr(f.reason)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
