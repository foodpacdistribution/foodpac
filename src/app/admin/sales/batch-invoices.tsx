"use client";

import { Mail, X } from "lucide-react";
import { useState } from "react";
import { type BatchResult, emailMany, finaliseMany } from "@/app/actions/sales";
import { useT } from "@/components/i18n";
import { btn, Spinner } from "@/components/ui";
import type { InvoiceStatus, SalesStatus } from "@/lib/db/schema";

type Row = { id: string; number: string; status: SalesStatus; invoiceStatus: InvoiceStatus; emailed: boolean; waiting: number };

export type BatchReport = { finalised: number; emailed: number; failed: { number: string; reason: string; step: "finalise" | "email" }[] };

/** Invoices sent per request (the server takes at most this many). */
const EMAILS_PER_CALL = 5;

/** Finalises the ticked orders' invoices in one go, and emails the ones not emailed yet. */
export function BatchInvoices({ rows, emailEnabled, onDone, onResult }: { rows: Row[]; emailEnabled: boolean; onDone: () => void; onResult: (r: BatchReport) => void }) {
  const tr = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const proforma = rows.filter((r) => r.status === "confirmed" && r.invoiceStatus === "proforma");
  const toEmail = rows.filter((r) => r.status === "confirmed" && (r.invoiceStatus === "proforma" || !r.emailed));
  const skipped = rows.length - toEmail.length;
  const waiting = proforma.filter((r) => r.waiting > 0).length;

  async function go(email: boolean) {
    const list = email ? toEmail : proforma;
    const lines = [
      ...(proforma.length
        ? [
            tr("Make {n} invoices final? They become tax invoices, dated today, and the orders are locked until reopened.", { n: proforma.length }),
            ...(waiting ? [tr("{n} of them are still waiting for stock and will be billed as ordered.", { n: waiting })] : []),
          ]
        : []),
      ...(email ? [tr("{n} invoices will be emailed to the customers, each with a PDF and their statement.", { n: list.length })] : []),
      ...(email && skipped ? [tr("{n} others are left out (already emailed, cancelled or not confirmed).", { n: skipped })] : []),
    ];
    if (!confirm(lines.join("\n\n"))) return;
    const report: BatchReport = { finalised: 0, emailed: 0, failed: [] };
    const add = (step: "finalise" | "email", r: { ok: true; data?: BatchResult } | { ok: false; error: string }, numbers: string[]) => {
      if (!r.ok) report.failed.push(...numbers.map((number) => ({ number, reason: r.error, step })));
      else if (r.data) {
        report[step === "finalise" ? "finalised" : "emailed"] += r.data.done;
        report.failed.push(...r.data.failed.map((f) => ({ ...f, step })));
      }
      return r.ok;
    };
    try {
      if (proforma.length) {
        setBusy(tr("Finalising…"));
        // All final before any email goes, so each customer's statement has every new invoice on it.
        add("finalise", await finaliseMany(proforma.map((r) => r.id)), proforma.map((r) => r.number));
      }
      if (email) {
        const failed = new Set(report.failed.map((f) => f.number));
        const send = list.filter((r) => !failed.has(r.number));
        for (let i = 0; i < send.length; i += EMAILS_PER_CALL) {
          setBusy(tr("Emailing {i} of {n}…", { i: i + 1, n: send.length }));
          const some = send.slice(i, i + EMAILS_PER_CALL);
          add("email", await emailMany(some.map((r) => r.id)), some.map((r) => r.number));
        }
      }
      onDone();
    } catch {
      // The connection dropped part way: what was done stays done, and trying again skips it.
      report.failed.push({ number: "—", reason: tr("The connection dropped. Reload the page and run it again: invoices already emailed are skipped."), step: email ? "email" : "finalise" });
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
  return (
    <>
      {proforma.length > 0 && (
        <button type="button" onClick={() => go(false)} className={btn("secondary", "sm")}>
          {tr("Finalise ({n})", { n: proforma.length })}
        </button>
      )}
      {emailEnabled && toEmail.length > 0 && (
        <button type="button" onClick={() => go(true)} className={btn("secondary", "sm")}>
          <Mail className="size-3.5" /> {tr(proforma.length ? "Finalise & email ({n})" : "Email invoices ({n})", { n: toEmail.length })}
        </button>
      )}
    </>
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
            report.finalised > 0 && tr("{n} invoices finalised", { n: report.finalised }),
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
              <b>{f.number}</b> · {f.step === "finalise" ? tr("not finalised") : tr("not emailed")}: {tr(f.reason)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
