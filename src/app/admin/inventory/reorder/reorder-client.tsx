"use client";

import { ArrowLeft, ClipboardList } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { savePurchaseOrder } from "@/app/actions/purchasing";
import { FormError } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, btn, Card, cx, EmptyState, inputCls, PageHeader } from "@/components/ui";
import { aud } from "@/lib/money";
import type { ReorderLine } from "@/lib/purchasing/reorder";
import { formatCartons } from "@/lib/stock-units";

type Supplier = { id: string; name: string };

/**
 * What to buy: products that will run out within the weeks to cover, grouped by the supplier they
 * were last bought from. Each group becomes a draft purchase order (checked lines, quantities as
 * set here), opened straight after for a last look before it's sent.
 */
export function ReorderClient({ lines, suppliers, today, lookbackWeeks, coverWeeks }: { lines: ReorderLine[]; suppliers: Supplier[]; today: string; lookbackWeeks: number; coverWeeks: number }) {
  const tr = useT();
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? lines : lines.filter((l) => l.suggest > 0);
  const groups = useMemo(() => {
    const m = new Map<string, { supplierId: string | null; supplierName: string | null; lines: ReorderLine[] }>();
    for (const l of shown) {
      const k = l.supplierId ?? "";
      if (!m.has(k)) m.set(k, { supplierId: l.supplierId, supplierName: l.supplierName, lines: [] });
      m.get(k)!.lines.push(l);
    }
    // Suppliers by name, products never bought on a purchase order last.
    return [...m.values()].sort((a, b) => (a.supplierName === null ? 1 : b.supplierName === null ? -1 : a.supplierName.localeCompare(b.supplierName)));
  }, [shown]);
  const qs = (patch: Record<string, number>) => {
    const u = new URLSearchParams({ weeks: String(lookbackWeeks), cover: String(coverWeeks), ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v)])) });
    return `/admin/inventory/reorder?${u}`;
  };

  return (
    <>
      <PageHeader
        title={tr("Reorder suggestions")}
        subtitle={tr("How fast each product sells (orders here and old-system invoices taken off stock), how long the stock lasts, and what to order to cover the coming weeks, in whole cartons. On order and customers waiting are counted.")}
        actions={
          <Link href="/admin/inventory" className={btn("secondary")}>
            <ArrowLeft className="size-4" /> {tr("Inventory")}
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span className="flex items-center gap-1">
          <span className="text-slate-500">{tr("Sales over")}</span>
          {[4, 8, 12].map((w) => (
            <Link key={w} href={qs({ weeks: w })} className={btn(w === lookbackWeeks ? "primary" : "ghost", "sm")}>
              {tr("{n} weeks", { n: w })}
            </Link>
          ))}
        </span>
        <span className="flex items-center gap-1">
          <span className="text-slate-500">{tr("Order enough for")}</span>
          {[2, 4, 6, 8].map((w) => (
            <Link key={w} href={qs({ cover: w })} className={btn(w === coverWeeks ? "primary" : "ghost", "sm")}>
              {tr("{n} weeks", { n: w })}
            </Link>
          ))}
        </span>
        <label className="ml-auto flex items-center gap-2 text-slate-600">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> {tr("Also show products with enough stock")}
        </label>
      </div>
      {groups.length === 0 ? (
        <Card>
          <EmptyState icon={ClipboardList} title={tr("Nothing to reorder")}>
            {lines.length === 0
              ? tr("No sales recorded in this period yet. Suggestions appear as orders and old-system invoices come off stock.")
              : tr("Stock and what's on order cover the coming weeks for everything that's selling.")}
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <SupplierGroup key={g.supplierId ?? "none"} group={g} suppliers={suppliers} today={today} />
          ))}
        </div>
      )}
    </>
  );
}

function SupplierGroup({ group, suppliers, today }: { group: { supplierId: string | null; supplierName: string | null; lines: ReorderLine[] }; suppliers: Supplier[]; today: string }) {
  const tr = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(group.supplierId ?? "");
  // Per line: chosen or not, and how many (cartons for products with a carton size, else units).
  const [chosen, setChosen] = useState<Record<string, boolean>>(() => Object.fromEntries(group.lines.map((l) => [l.id, l.suggest > 0])));
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(group.lines.map((l) => [l.id, String(l.perCarton ? l.suggest / l.perCarton : l.suggest)])));
  const units = (l: ReorderLine) => Math.max(0, Math.round(Number(qty[l.id]) || 0)) * (l.perCarton ?? 1);
  const picked = group.lines.filter((l) => chosen[l.id] && units(l) > 0);
  const total = picked.reduce((t, l) => t + units(l) * (l.unitCost ?? 0), 0);

  const create = () =>
    start(async () => {
      setError(null);
      const r = await savePurchaseOrder(null, {
        supplierId,
        orderDate: today,
        expectedDate: "",
        supplierReference: "",
        notes: "From reorder suggestions",
        lines: picked.map((l) => ({ productId: l.id, qty: String(units(l)), unitCost: String(l.unitCost ?? 0) })),
      });
      if (!r.ok) return setError(r.error);
      router.push(`/admin/purchase-orders/${r.data!.id}`);
    });

  return (
    <Card className="overflow-x-auto">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        {group.supplierId ? (
          <p className="font-semibold text-slate-900">{group.supplierName}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold text-slate-900">{tr("Not bought on a purchase order yet")}</p>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={cx(inputCls, "h-9 w-56")}>
              <option value="">{tr("Choose a supplier…")}</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <span className="text-sm text-slate-500">
          {tr("{n} products", { n: picked.length })}
          {total > 0 && <> · {tr("about {amount} ex GST", { amount: aud(Math.round(total * 100)) })}</>}
        </span>
        <button className={btn("primary", "sm", "ml-auto")} disabled={pending || !picked.length || !supplierId} onClick={create}>
          {pending ? tr("Creating…") : tr("Create draft purchase order")}
        </button>
      </div>
      {error && (
        <div className="px-4 pt-3">
          <FormError message={error} />
        </div>
      )}
      <table className="w-full min-w-[820px] text-sm">
        <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="w-10 px-3 py-2" />
            <th className="px-2 py-2 font-medium">{tr("Product")}</th>
            <th className="px-2 py-2 text-right font-medium">{tr("Sold a week")}</th>
            <th className="px-2 py-2 text-right font-medium">{tr("Stock")}</th>
            <th className="px-2 py-2 text-right font-medium">{tr("Lasts")}</th>
            <th className="px-2 py-2 text-right font-medium">{tr("On order")}</th>
            <th className="px-2 py-2 font-medium">{tr("Order")}</th>
            <th className="px-3 py-2 text-right font-medium">{tr("Unit cost")}</th>
          </tr>
        </thead>
        <tbody>
          {group.lines.map((l) => (
            <tr key={l.id} className={cx("border-b border-line last:border-0", !chosen[l.id] && "text-slate-400")}>
              <td className="px-3 py-2">
                <input type="checkbox" aria-label={l.name} checked={!!chosen[l.id]} onChange={(e) => setChosen((c) => ({ ...c, [l.id]: e.target.checked }))} />
              </td>
              <td className="px-2 py-2">
                <p className="font-medium text-slate-900">{l.name}</p>
                <p className="text-xs text-slate-500">
                  {l.sku}
                  {l.waiting > 0 && <span className="ml-2 text-red-600">{tr("{n} waiting", { n: l.waiting })}</span>}
                </p>
              </td>
              <td className="px-2 py-2 text-right tabular-nums">{formatCartons(Math.round(l.perWeek), l.perCarton)}</td>
              <td className="px-2 py-2 text-right tabular-nums">{formatCartons(l.stock, l.perCarton)}</td>
              <td className="px-2 py-2 text-right">
                {l.weeksLeft === null ? (
                  "—"
                ) : (
                  <Badge tone={l.weeksLeft < 1 ? "red" : l.weeksLeft < 2 ? "amber" : "slate"}>{tr("{n} wk", { n: l.weeksLeft })}</Badge>
                )}
              </td>
              <td className="px-2 py-2 text-right tabular-nums text-slate-600">{l.onOrder ? formatCartons(l.onOrder, l.perCarton) : "—"}</td>
              <td className="px-2 py-2">
                <span className="flex items-center gap-1.5">
                  <input
                    inputMode="numeric"
                    value={qty[l.id]}
                    onChange={(e) => setQty((q) => ({ ...q, [l.id]: e.target.value }))}
                    aria-label={tr("Quantity")}
                    className={cx(inputCls, "h-8 w-20 max-w-20 text-right")}
                  />
                  <span className="text-xs text-slate-500">{l.perCarton ? tr("ctn") : tr(l.unit)}</span>
                </span>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{l.unitCost !== null ? aud(Math.round(l.unitCost * 100)) : <span className="text-slate-400">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
