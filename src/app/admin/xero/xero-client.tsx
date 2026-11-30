"use client";

import { Check, Download, FileSpreadsheet, TriangleAlert, Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { downloadXeroBatch, exportXero, fixedInXero, markXero, saveXeroAccount, undoXero } from "@/app/actions/xero";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { Tx, useT } from "@/components/i18n";
import Link from "@/components/link";
import { btn, Card, CardHeader, cx, EmptyState, inputCls } from "@/components/ui";
import { prettyDate } from "@/lib/dates";
import { aud } from "@/lib/money";

type Ready = { id: string; number: string; contact: string; issued: string; due: string | null; gstCents: number; totalCents: number; creditCents: number };
type Result = { ok: true; message?: string; data?: { csv: string; filename: string } } | { ok: false; error: string };

function save({ csv, filename }: { csv: string; filename: string }) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  URL.revokeObjectURL(url);
}

const FIX = {
  cancelled: "Cancelled here: void it in Xero",
  reopened: "Reopened here as a proforma: it will change",
  changed: "Finalised again since: correct it in Xero",
} as const;

export function XeroClient(p: {
  ready: Ready[];
  blocked: { id: string; number: string; contact: string; totalCents: number; reason: string }[];
  batches: { key: string; when: string; invoices: number; totalCents: number }[];
  toFix: { id: string; number: string; customer: string; totalCents: number; what: keyof typeof FIX }[];
  range: { from: string; to: string };
  today: string;
  batchSize: number;
  account: string;
}) {
  const tr = useT();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [account, setAccount] = useState(p.account);
  const run = (fn: () => Promise<Result>) =>
    start(async () => {
      const r = await fn();
      if (r.ok && r.data) save(r.data);
      if (!r.ok || r.message) setToast({ id: Date.now(), text: r.ok ? r.message! : r.error, tone: r.ok ? "ok" : "warn" });
    });
  const next = p.ready.slice(0, p.batchSize);
  const total = p.ready.reduce((t, r) => t + r.totalCents, 0);

  return (
    <div className="space-y-4">
      {p.toFix.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/60">
          <CardHeader title={<span className="flex items-center gap-2"><TriangleAlert className="size-4 text-amber-600" /> {tr("Changed after going to Xero")}</span>} subtitle={tr("Xero still has the old version. Correct it there, then tick it off.")} />
          <ul className="divide-y divide-line text-sm">
            {p.toFix.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span className="min-w-0">
                  <Link href={`/admin/sales/${f.id}`} className="font-semibold text-blue-700 hover:underline">{f.number}</Link> · {f.customer} · {aud(f.totalCents)}
                  <span className="block text-xs text-slate-600">{tr(FIX[f.what])}</span>
                </span>
                {f.what !== "reopened" && (
                  <button type="button" disabled={pending} onClick={() => run(() => fixedInXero(f.id))} className={btn("secondary", "sm")}>
                    <Check className="size-3.5" /> {tr("Done in Xero")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title={tr("Waiting to go to Xero ({n})", { n: p.ready.length })} subtitle={tr("{amount} including GST", { amount: aud(total) })} />
        <div className="flex flex-wrap items-end gap-2 border-b border-line px-4 py-3">
          <form action="/admin/xero" className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-slate-500">
              {tr("Invoice date from")}
              <input type="date" name="from" defaultValue={p.range.from} max={p.today} className={cx(inputCls, "mt-0.5")} />
            </label>
            <label className="text-xs text-slate-500">
              {tr("to")}
              <input type="date" name="to" defaultValue={p.range.to} max={p.today} className={cx(inputCls, "mt-0.5")} />
            </label>
            <button className={btn("secondary")}>{tr("Show")}</button>
          </form>
          <label className="text-xs text-slate-500">
            {tr("Xero sales account")}
            <span className="mt-0.5 flex gap-1">
              <input value={account} maxLength={10} onChange={(e) => setAccount(e.target.value)} className={cx(inputCls, "w-24")} />
              {account.trim() !== p.account && (
                <button type="button" disabled={pending} onClick={() => run(() => saveXeroAccount(account))} className={btn("secondary")}>
                  {tr("Save")}
                </button>
              )}
            </span>
          </label>
          {p.ready.length > 0 && (
            <span className="ml-auto flex flex-wrap gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => confirm(tr("Mark {n} invoices as already in Xero? No file is made, and they won't be exported.", { n: p.ready.length })) && run(() => markXero(p.ready.map((r) => r.id)))}
                className={btn("ghost")}
              >
                {tr("Already in Xero ({n})", { n: p.ready.length })}
              </button>
              <button type="button" disabled={pending || account.trim() !== p.account} onClick={() => run(() => exportXero(next.map((r) => r.id)))} className={btn("primary")}>
                <Download className="size-4" /> {tr("Download for Xero ({n})", { n: next.length })}
              </button>
            </span>
          )}
        </div>
        {p.ready.length > p.batchSize && (
          <p className="border-b border-line bg-slate-50 px-4 py-2 text-xs text-slate-600">{tr("One file has up to {n} invoices. Import it first, then download the next.", { n: p.batchSize })}</p>
        )}
        {p.ready.length === 0 ? (
          <EmptyState icon={FileSpreadsheet} title={tr("No invoices waiting")}>
            {tr("Finalised invoices appear here until they've gone to Xero.")}
          </EmptyState>
        ) : (
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  {["Invoice", "Customer", "Date", "Due"].map((h) => (
                    <th key={h} className="px-4 py-2 font-medium">{tr(h)}</th>
                  ))}
                  <th className="px-4 py-2 text-right font-medium">{tr("GST")}</th>
                  <th className="px-4 py-2 text-right font-medium">{tr("Total")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {p.ready.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2"><Link href={`/admin/sales/${r.id}`} className="font-semibold text-blue-700 hover:underline">{r.number}</Link></td>
                    <td className="px-4 py-2">
                      {r.contact}
                      {r.creditCents > 0 && <span className="block text-xs text-amber-700">{tr("{amount} store credit to allocate in Xero", { amount: aud(r.creditCents) })}</span>}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap"><Tx>{prettyDate(r.issued)}</Tx></td>
                    <td className="px-4 py-2 whitespace-nowrap"><Tx>{prettyDate(r.due ?? r.issued)}</Tx></td>
                    <td className="px-4 py-2 text-right tabular-nums">{aud(r.gstCents)}</td>
                    <td className="px-4 py-2 text-right font-medium tabular-nums">{aud(r.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {p.blocked.length > 0 && (
        <Card>
          <CardHeader title={tr("Enter by hand ({n})", { n: p.blocked.length })} subtitle={tr("Xero would work out a different total for these, so they're left out of the file.")} />
          <ul className="divide-y divide-line text-sm">
            {p.blocked.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span>
                  <Link href={`/admin/sales/${b.id}`} className="font-semibold text-blue-700 hover:underline">{b.number}</Link> · {b.contact} · {aud(b.totalCents)}
                  <span className="block text-xs text-slate-500">{tr(b.reason)}</span>
                </span>
                <button type="button" disabled={pending} onClick={() => run(() => markXero([b.id]))} className={btn("secondary", "sm")}>
                  <Check className="size-3.5" /> {tr("Done in Xero")}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="p-4 text-sm text-slate-600">
        <p className="font-semibold text-slate-900">{tr("How to import it")}</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5">
          <li>{tr("In Xero open Business → Invoices → Import and choose the file. Don't open and save it in Excel first.")}</li>
          <li>{tr("Choose “Tax exclusive” when Xero asks about the amounts.")}</li>
          <li>{tr("The invoices come in as drafts. Check the first few, then approve them all.")}</li>
        </ol>
        <p className="mt-2 text-xs">{tr("Customers are matched by name, so a customer named differently in Xero becomes a new contact. The tax rates used are GST on Income and GST Free Income.")}</p>
      </Card>

      {p.batches.length > 0 && (
        <Card>
          <CardHeader title={tr("Recent exports")} />
          <ul className="divide-y divide-line text-sm">
            {p.batches.map((b) => (
              <li key={b.key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span>
                  <span className="font-medium">{b.when}</span> · {tr(b.invoices === 1 ? "{n} invoice" : "{n} invoices", { n: b.invoices })} · {aud(b.totalCents)}
                </span>
                <span className="flex gap-1.5">
                  <button type="button" disabled={pending} onClick={() => run(() => downloadXeroBatch(b.key))} className={btn("secondary", "sm")}>
                    <Download className="size-3.5" /> {tr("Download again")}
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => confirm(tr("Put these {n} invoices back on the waiting list? Only if they were never imported into Xero.", { n: b.invoices })) && run(() => undoXero(b.key))}
                    className={btn("ghost", "sm")}
                  >
                    <Undo2 className="size-3.5" /> {tr("Undo")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}
