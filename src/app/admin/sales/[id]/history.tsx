import { Ban, CalendarClock, CircleAlert, CircleDollarSign, FileText, Mail, PackageCheck, Pencil, RotateCcw, ShoppingCart, Split } from "lucide-react";
import Link from "@/components/link";
import { T } from "@/components/i18n";
import { Card, CardHeader, cx } from "@/components/ui";
import type { HistoryEntry } from "@/lib/order-history";

const ICON: Record<HistoryEntry["kind"], { icon: typeof Mail; tone: string }> = {
  placed: { icon: ShoppingCart, tone: "bg-blue-50 text-blue-600" },
  invoice: { icon: FileText, tone: "bg-slate-100 text-slate-600" },
  email: { icon: Mail, tone: "bg-slate-100 text-slate-600" },
  money: { icon: CircleDollarSign, tone: "bg-emerald-50 text-emerald-600" },
  refund: { icon: RotateCcw, tone: "bg-amber-50 text-amber-600" },
  delivery: { icon: PackageCheck, tone: "bg-emerald-50 text-emerald-600" },
  failed: { icon: CircleAlert, tone: "bg-red-50 text-red-600" },
  change: { icon: Pencil, tone: "bg-violet-50 text-violet-600" },
  cancelled: { icon: Ban, tone: "bg-red-50 text-red-600" },
  back_order: { icon: Split, tone: "bg-amber-50 text-amber-600" },
};

/** The order's history, oldest first: who did what, and when. */
export function OrderHistory({ entries }: { entries: (Omit<HistoryEntry, "at"> & { at: string })[] }) {
  return (
    <Card>
      <CardHeader title={<T>{"Order history"}</T>} subtitle={<T>{"Who did what to this order, and when."}</T>} />
      <ol className="px-4 py-2">
        {entries.map((e, i) => {
          const { icon: Icon, tone } = e.kind === "delivery" && e.title === "Delivery day moved" ? { icon: CalendarClock, tone: "bg-blue-50 text-blue-600" } : ICON[e.kind];
          const title = (
            <span className="font-medium text-slate-800">
              <T vars={e.vars}>{e.title}</T>
            </span>
          );
          return (
            <li key={i} className="relative flex gap-3 py-2.5">
              {i < entries.length - 1 && <span className="absolute top-10 bottom-0 left-[15px] w-px bg-line" aria-hidden />}
              <span className={cx("relative grid size-8 shrink-0 place-items-center rounded-full", tone)}>
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1 pt-1 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  {e.href ? (
                    <Link href={e.href} className="hover:underline">
                      {title}
                    </Link>
                  ) : (
                    title
                  )}
                  <span className="text-xs text-slate-400 tabular-nums">{e.at}</span>
                </div>
                {(e.by || e.detail) && (
                  <p className="text-xs break-words text-slate-500">
                    {e.by && <span className="text-slate-600">{e.by}</span>}
                    {e.by && e.detail && " · "}
                    {e.detail}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
