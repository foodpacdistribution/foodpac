import { T, Tx } from "@/components/i18n";
import { Badge } from "@/components/ui";
import type { CustomerCart } from "@/lib/customer-carts";
import { aud } from "@/lib/money";

const ISSUE = { inactive: "No longer sold", out: "Out of stock", short: "Not enough stock" } as const;

/** What's in one customer's cart, for staff: products, quantities and what it comes to. */
export function CartContents({ cart }: { cart: CustomerCart }) {
  return (
    <>
      <ul className="divide-y divide-line text-sm">
        {cart.lines.map((l) => (
          <li key={l.productId} className="flex items-start justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="font-medium text-slate-900">{l.name}</p>
              <p className="text-xs text-slate-500">{[l.sku, l.packSize].filter(Boolean).join(" · ")}</p>
              {l.issue && (
                <Badge tone="red" className="mt-1">
                  <T>{ISSUE[l.issue]}</T>
                </Badge>
              )}
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <p className="font-medium text-slate-900">
                {l.qty} <Tx>{l.byCarton ? "carton" : l.unit}</Tx>
              </p>
              {l.byCarton && (
                <p className="text-xs text-slate-400">
                  {l.units} <Tx>{l.unit}</Tx>
                </p>
              )}
              <p className="text-xs text-slate-500">{aud(l.lineCents)}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="flex justify-between border-t border-line px-4 py-2.5 text-sm font-semibold">
        <span>
          <T>{"Subtotal (ex GST)"}</T>
        </span>
        <span className="tabular-nums">{aud(cart.subtotalCents)}</span>
      </p>
    </>
  );
}
