"use client";

import { FileText, Mail, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { emailStatements } from "@/app/actions/statements";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, cx, inputCls, Spinner } from "@/components/ui";
import { aud } from "@/lib/money";

export type StatementRow = {
  id: string;
  name: string;
  code: string;
  /** Where it would go; null = nowhere to send it. */
  email: string | null;
  held: boolean;
  invoices: number;
  owingCents: number;
  overdueCents: number;
  oldestDue: string | null;
  lastSent: string | null;
  sentThisMonth: boolean;
};

type Report = { done: number; failed: { name: string; reason: string }[] };
const VIEWS = [
  { key: "all", label: "All" },
  { key: "overdue", label: "Overdue" },
  { key: "unsent", label: "Not sent this month" },
] as const;

/** Sent per request (the server takes at most this many). */
const PER_CALL = 5;

/** The customers who owe, to tick and email. Only ones with an email address can be ticked. */
export function StatementList({ rows, emailEnabled, automatic }: { rows: StatementRow[]; emailEnabled: boolean; automatic: boolean }) {
  const tr = useT();
  const router = useRouter();
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("all");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);

  const find = q.trim().toLowerCase();
  const shown = rows.filter((r) => (view === "all" || (view === "overdue" ? r.overdueCents > 0 : !r.sentThisMonth)) && (!find || `${r.name} ${r.code} ${r.email ?? ""}`.toLowerCase().includes(find)));
  const canSend = (r: StatementRow) => emailEnabled && !!r.email;
  const sendable = shown.filter(canSend);
  // What's sent is what's ticked and in view: a tick hidden by a search isn't sent unseen.
  const chosen = sendable.filter((r) => picked.has(r.id));
  const tick = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  async function send() {
    const again = chosen.filter((r) => r.sentThisMonth).length;
    const lines = [
      tr("Email a statement to {n} customers, {amount} owing in all?", { n: chosen.length, amount: aud(chosen.reduce((t, r) => t + r.owingCents, 0)) }),
      ...(again ? [tr("{n} of them already got one this month and will get another.", { n: again })] : []),
    ];
    if (!confirm(lines.join("\n\n"))) return;
    const out: Report = { done: 0, failed: [] };
    setReport(null);
    try {
      for (let i = 0; i < chosen.length; i += PER_CALL) {
        setBusy(tr("Emailing {i} of {n}…", { i: i + 1, n: chosen.length }));
        const some = chosen.slice(i, i + PER_CALL);
        const r = await emailStatements(some.map((x) => x.id));
        if (!r.ok) out.failed.push(...some.map((x) => ({ name: x.name, reason: r.error })));
        else if (r.data) {
          out.done += r.data.done;
          out.failed.push(...r.data.failed);
        }
        tick(some.map((x) => x.id), false);
      }
    } catch {
      out.failed.push({ name: "—", reason: "The connection dropped. Reload the page: Last sent shows who already got theirs." });
    } finally {
      setBusy(null);
      setReport(out);
      router.refresh();
    }
  }

  return (
    <>
      {!emailEnabled && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">{tr("Email isn't set up, so statements can't be sent from here. You can still open and print the PDFs.")}</p>}
      {report && (
        <div role="status" className={cx("mb-3 rounded-xl border px-3.5 py-2.5 text-sm", report.failed.length ? "border-amber-200 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900")}>
          <div className="flex items-start justify-between gap-3">
            <p className="font-semibold">
              {[report.done > 0 && tr("{n} statements emailed", { n: report.done }), report.failed.length > 0 && tr("{n} statements not sent", { n: report.failed.length })].filter(Boolean).join(" · ")}
            </p>
            <button type="button" onClick={() => setReport(null)} aria-label={tr("Close")} className="shrink-0 opacity-60 hover:opacity-100">
              <X className="size-4" />
            </button>
          </div>
          {report.failed.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-xs">
              {report.failed.map((f, i) => (
                <li key={i}>
                  <b>{f.name}</b> · {tr(f.reason)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative w-full sm:w-72">
          <span className="sr-only">{tr("Search")}</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Customer, code or email")} className={cx(inputCls, "pl-9")} />
        </label>
        {VIEWS.map((v) => (
          <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => setView(v.key)} className={btn(view === v.key ? "primary" : "secondary", "sm")}>
            {tr(v.label)}
          </button>
        ))}
        <span className="ml-auto flex items-center gap-2">
          {busy ? (
            <span role="status" className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-900">
              <Spinner /> {busy}
            </span>
          ) : (
            emailEnabled && (
              <button type="button" disabled={!chosen.length} onClick={send} className={btn("primary")}>
                <Mail className="size-4" /> {tr("Email statements ({n})", { n: chosen.length })}
              </button>
            )
          )}
        </span>
      </div>

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="w-10 px-3 py-2.5">
                <input type="checkbox" aria-label={tr("Select all")} disabled={!sendable.length || !!busy} checked={sendable.length > 0 && chosen.length === sendable.length} onChange={(e) => tick(sendable.map((r) => r.id), e.target.checked)} />
              </th>
              <th className="px-2 py-2.5 font-medium">{tr("Customer")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Unpaid invoices")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Owing")}</th>
              <th className="px-2 py-2.5 text-right font-medium">{tr("Overdue")}</th>
              <th className="px-4 py-2.5 font-medium">{tr("Sends to")}</th>
              <th className="px-2 py-2.5 font-medium">{tr("Last sent")}</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={cx("border-b border-line last:border-0 hover:bg-slate-50/60", picked.has(r.id) && "bg-blue-50/50")}>
                <td className="px-3 py-2.5">
                  <input type="checkbox" aria-label={tr("Select {number}", { number: r.name })} disabled={!canSend(r) || !!busy} checked={canSend(r) && picked.has(r.id)} onChange={(e) => tick([r.id], e.target.checked)} />
                </td>
                <td className="px-2 py-2.5">
                  <Link href={`/admin/customers/${r.id}`} className="font-semibold text-blue-700 hover:underline">
                    {r.name}
                  </Link>
                  <span className="ml-1.5 font-mono text-xs text-slate-500">{r.code}</span>
                  {r.held && <Badge tone="red" className="ml-1.5">{tr("Account locked")}</Badge>}
                </td>
                <td className="px-2 py-2.5 text-right tabular-nums">
                  <Link href={`/admin/invoices?customer=${r.id}&status=unpaid`} className="hover:text-blue-700 hover:underline">
                    {r.invoices}
                  </Link>
                </td>
                <td className="px-2 py-2.5 text-right font-medium tabular-nums">{aud(r.owingCents)}</td>
                <td className="px-2 py-2.5 text-right tabular-nums">
                  {r.overdueCents > 0 ? (
                    <>
                      <span className="font-medium text-red-700">{aud(r.overdueCents)}</span>
                      {r.oldestDue && <span className="block text-xs whitespace-nowrap text-slate-500">{tr("since {date}", { date: r.oldestDue })}</span>}
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td className="px-4 py-2.5 break-all text-slate-600">{r.email ?? <span className="text-amber-700">{tr("No email address")}</span>}</td>
                <td className="px-2 py-2.5 whitespace-nowrap">
                  {r.lastSent ? <span className={r.sentThisMonth ? "text-emerald-700" : "text-slate-500"}>{r.lastSent}</span> : <span className="text-slate-400">{tr("Never sent")}</span>}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <a href={`/admin/statements/pdf?customer=${r.id}`} target="_blank" className={btn("secondary", "sm")}>
                    <FileText className="size-3.5" /> PDF
                  </a>
                </td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  {tr("No customers match.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
      <p className="mt-3 text-xs text-slate-500">
        {automatic ? tr("Statements also go out by themselves on the 1st of each month, to customers not sent one yet that month.") : tr("To have these go out by themselves on the 1st of each month, switch it on in Settings.")}
      </p>
    </>
  );
}
