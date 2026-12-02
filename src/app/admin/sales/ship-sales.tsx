"use client";

import { Send, Truck, X } from "lucide-react";
import { useState, useTransition } from "react";
import { shipSales } from "@/app/actions/shipments";
import { useT } from "@/components/i18n";
import { btn, cx, inputCls, Spinner } from "@/components/ui";

export type ShipReport = { ok: boolean; made: string[]; skipped: string[] };

/**
 * In the Sales Orders selection bar: puts the ticked confirmed orders on a driver's shipment (one
 * per delivery day), or on it and straight to their phone.
 */
export function ShipToDriver({ ids, drivers, onDone }: { ids: string[]; drivers: { id: string; name: string }[]; onDone: (r: ShipReport) => void }) {
  const tr = useT();
  const [driverId, setDriverId] = useState("");
  const [busy, setBusy] = useState<"add" | "send" | null>(null);
  const [, start] = useTransition();
  if (!drivers.length || !ids.length) return null;
  const go = (send: boolean) => {
    setBusy(send ? "send" : "add");
    start(async () => {
      const r = await shipSales(ids, driverId, { send });
      setBusy(null);
      onDone(r.ok ? { ok: true, made: r.data?.made ?? [], skipped: r.data?.skipped ?? [] } : { ok: false, made: [], skipped: r.error.split("\n") });
    });
  };
  return (
    <span className="flex items-center gap-1">
      <span className="w-36 shrink-0">
        <select aria-label={tr("Driver")} value={driverId} onChange={(e) => setDriverId(e.target.value)} className={cx(inputCls, "h-8 py-0 text-xs")}>
          <option value="">{tr("Choose a driver…")}</option>
          {drivers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </span>
      <button type="button" disabled={!driverId || !!busy} onClick={() => go(false)} className={btn("secondary", "sm")} title={tr("Added to the driver's shipment for each order's delivery day. Print the docket, then send it.")}>
        {busy === "add" ? <Spinner /> : <Truck className="size-3.5" />} {tr("Add to shipment ({n})", { n: ids.length })}
      </button>
      <button type="button" disabled={!driverId || !!busy} onClick={() => go(true)} className={btn("secondary", "sm")}>
        {busy === "send" ? <Spinner /> : <Send className="size-3.5" />} {tr("Add & send")}
      </button>
    </span>
  );
}

/** What adding to a shipment did, staying until closed: the shipments, and which orders were left off and why. */
export function ShipReportCard({ report, onClose }: { report: ShipReport; onClose: () => void }) {
  const tr = useT();
  const bad = !report.ok || report.skipped.length > 0;
  return (
    <div role="status" className={`mb-3 rounded-xl border px-3.5 py-2.5 text-sm ${bad ? "border-amber-200 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          {report.made.map((m) => (
            <p key={m} className="font-semibold">
              {m}
            </p>
          ))}
          {!report.made.length && <p className="font-semibold">{tr(report.ok ? "Nothing to do" : report.skipped[0] ?? "")}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label={tr("Close")} className="shrink-0 opacity-60 hover:opacity-100">
          <X className="size-4" />
        </button>
      </div>
      {(report.ok ? report.skipped : report.skipped.slice(1)).length > 0 && (
        <>
          {report.ok && <p className="mt-1.5 text-xs font-semibold">{tr("Left off:")}</p>}
          <ul className="mt-0.5 space-y-0.5 text-xs">
            {(report.ok ? report.skipped : report.skipped.slice(1)).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
