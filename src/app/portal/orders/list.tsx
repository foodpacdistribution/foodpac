import { ChevronRight } from "lucide-react";
import Link from "@/components/link";
import { prettyDate } from "@/lib/dates";
import { aud } from "@/lib/money";
import { OrderPill, PaymentPill, Pill } from "../badges";
import { StageBadge } from "../stage";
import type { listSalesOrders } from "./data";
import { T, Tx } from "@/components/i18n";

export function SalesOrderList({ rows }: { rows: Awaited<ReturnType<typeof listSalesOrders>> }) {
  return (
    <div className="mt-4 border-y border-leaf-950/10">
      {rows.map((o) => (
        <Link key={o.id} href={`/portal/orders/${o.id}`} className="group flex items-center gap-4 border-b border-leaf-950/8 py-4 transition-colors last:border-0 hover:bg-white/50 sm:px-2">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">
              {o.number} <span className="font-normal text-leaf-900/50">· <T vars={{ n: o.items }}>{o.items === 1 ? "{n} item" : "{n} items"}</T></span>
            </p>
            <p className="text-xs text-leaf-900/60">
              <T>{"Ordered"}</T>{" "}{<Tx>{prettyDate(o.orderedOn, { day: "numeric", month: "short", year: "numeric" })}</Tx>} · {o.pickup ? <T>{"Pickup"}</T> : <><T>{"Delivery"}</T>{" "}{<Tx>{prettyDate(o.deliveryDate)}</Tx>}</>}
            </p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <OrderPill s={o.status} />
              {o.status !== "cancelled" && <PaymentPill s={o.paymentStatus} />}
              {o.delivery && !o.pickup && <StageBadge stage={o.delivery.stage} />}
              {o.pickup && o.status !== "cancelled" && (o.delivery?.stage === "delivered" ? <Pill tone="green"><T>{"Collected"}</T></Pill> : <Pill tone="slate"><T>{"To collect"}</T></Pill>)}
              {o.changeable && <Pill tone="amber">{"Can change until midnight"}</Pill>}
            </div>
          </div>
          <p className="font-display font-semibold tabular-nums">{aud(o.totalCents)}</p>
          <ChevronRight className="size-4 text-leaf-900/30 transition-transform group-hover:translate-x-0.5" />
        </Link>
      ))}
    </div>
  );
}
