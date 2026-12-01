import { asSold } from "./stock-units";

type PickItem = Parameters<typeof asSold>[0] & { sku: string; name: string; productId: string | null; backorderQty: number };

export type PickRow = {
  sku: string;
  name: string;
  productId: string | null;
  /** What `qty` and `waiting` are counted in: "carton" for lines bought by the carton, else the product's own unit. */
  unit: string;
  qty: number;
  /** Not on the shelf yet, so not to be picked. */
  waiting: number;
};

/**
 * What to take off the shelf, each product counted the way it was bought: a carton as 1 carton,
 * 8 packs as 8 packs, never both for the same goods. Bought both ways (by different customers),
 * a product has a row for each. Only when part of a carton is still waiting for stock is what's
 * there counted in packs.
 */
export function pickRows(items: PickItem[]): PickRow[] {
  const rows = new Map<string, PickRow>();
  const add = (it: PickItem, unit: string, qty: number, waiting: number) => {
    if (!qty && !waiting) return;
    const key = `${it.sku}\n${unit}`;
    const r = rows.get(key) ?? { sku: it.sku, name: it.name, productId: it.productId, unit, qty: 0, waiting: 0 };
    r.qty += qty;
    r.waiting += waiting;
    r.productId ??= it.productId;
    rows.set(key, r);
  };
  for (const it of items) {
    const sold = asSold(it);
    const per = sold.units === null ? 1 : sold.units / sold.qty;
    const ready = it.qty - it.backorderQty;
    const whole = Math.floor(ready / per);
    const waitingWhole = it.backorderQty % per === 0;
    add(it, sold.unit, whole, waitingWhole ? it.backorderQty / per : 0);
    if (per > 1) add(it, it.unit, ready - whole * per, waitingWhole ? 0 : it.backorderQty);
  }
  return [...rows.values()].sort((a, b) => a.sku.localeCompare(b.sku) || Number(b.unit === "carton") - Number(a.unit === "carton"));
}
