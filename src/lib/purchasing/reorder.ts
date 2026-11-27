import "server-only";
import { and, desc, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { productCosts } from "../costs";
import type { DB } from "../db";
import { inventoryMovements, products, purchaseOrderItems, purchaseOrders, suppliers } from "../db/schema";
import { listWaiting } from "../stock-allocation";
import { perCarton } from "../stock-units";

// What to buy: for each product, how fast it sells (from the stock ledger, so sales on the old
// system's invoices taken off here count as much as orders placed here), how long the stock on
// hand lasts, and how much to order to cover the coming weeks, in whole cartons. Grouped by the
// supplier it was last bought from, so each group can become a purchase order.

/** Movements that are sales: reserved by an order (less what cancelled orders gave back), and old-system invoices. */
const SALES = ["sale_reserved", "sale_released", "shipped"] as const;

export type ReorderLine = {
  id: string;
  sku: string;
  name: string;
  unit: string;
  perCarton: number | null;
  stock: number;
  /** On purchase orders not yet received (drafts included, so a draft made from here isn't suggested again). */
  onOrder: number;
  /** Customers' order lines waiting for stock. */
  waiting: number;
  /** Units sold over the look-back. */
  sold: number;
  perWeek: number;
  /** How long the stock on hand lasts at that pace; null when nothing sold. */
  weeksLeft: number | null;
  /** Units to order (whole cartons when the product has a carton size); 0 = enough. */
  suggest: number;
  /** Dollars a unit, ex GST: the last purchase order's price, else the product's cost. */
  unitCost: number | null;
  supplierId: string | null;
  supplierName: string | null;
};

export async function reorderSuggestions(db: DB, opts: { today: string; lookbackWeeks: number; coverWeeks: number; now?: Date }) {
  const days = opts.lookbackWeeks * 7;
  const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);
  const [items, soldRows, onOrderRows, lastBought, waiting, costs] = await Promise.all([
    db
      .select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, packSize: products.packSize, stock: products.stock })
      .from(products)
      .where(eq(products.active, true)),
    db
      .select({ productId: inventoryMovements.productId, sold: sql<string>`-sum(${inventoryMovements.qty})` })
      .from(inventoryMovements)
      .where(and(inArray(inventoryMovements.movementType, [...SALES]), gte(inventoryMovements.createdAt, since)))
      .groupBy(inventoryMovements.productId),
    db
      .select({ productId: purchaseOrderItems.productId, qty: sql<string>`sum(${purchaseOrderItems.orderedQty} - ${purchaseOrderItems.receivedQty})` })
      .from(purchaseOrderItems)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderItems.purchaseOrderId))
      .where(inArray(purchaseOrders.status, ["draft", "sent", "confirmed", "partially_received"]))
      .groupBy(purchaseOrderItems.productId),
    db
      .selectDistinctOn([purchaseOrderItems.productId], { productId: purchaseOrderItems.productId, supplierId: suppliers.id, supplierName: suppliers.name, unitCost: purchaseOrderItems.unitCost })
      .from(purchaseOrderItems)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderItems.purchaseOrderId))
      .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
      .where(and(notInArray(purchaseOrders.status, ["cancelled"]), eq(suppliers.active, true)))
      .orderBy(purchaseOrderItems.productId, desc(purchaseOrders.orderDate), desc(purchaseOrders.createdAt)),
    listWaiting(db),
    productCosts(db, opts.today),
  ]);
  const sold = new Map(soldRows.map((r) => [r.productId, Math.max(0, Number(r.sold) || 0)]));
  const onOrder = new Map(onOrderRows.map((r) => [r.productId, Number(r.qty) || 0]));
  const last = new Map(lastBought.map((r) => [r.productId, r]));
  const waitingBy = new Map<string, number>();
  for (const w of waiting) if (w.productId) waitingBy.set(w.productId, (waitingBy.get(w.productId) ?? 0) + Number(w.qty));

  const lines: ReorderLine[] = [];
  for (const p of items) {
    const s = sold.get(p.id) ?? 0;
    const wait = waitingBy.get(p.id) ?? 0;
    if (s <= 0 && wait <= 0) continue;
    const perDay = s / days;
    const coming = onOrder.get(p.id) ?? 0;
    const need = Math.ceil(perDay * opts.coverWeeks * 7) + wait - p.stock - coming;
    const per = perCarton(p.packSize);
    const suggest = need <= 0 ? 0 : per ? Math.ceil(need / per) * per : need;
    const l = last.get(p.id);
    const cost = costs.get(p.id);
    lines.push({
      id: p.id,
      sku: p.sku,
      name: p.name,
      unit: p.unit,
      perCarton: per,
      stock: p.stock,
      onOrder: coming,
      waiting: wait,
      sold: s,
      perWeek: Math.round(perDay * 7 * 10) / 10,
      weeksLeft: perDay > 0 ? Math.round((Math.max(0, p.stock) / (perDay * 7)) * 10) / 10 : null,
      suggest,
      unitCost: l ? Number(l.unitCost) : cost ? Math.round(cost.cents) / 100 : null,
      supplierId: l?.supplierId ?? null,
      supplierName: l?.supplierName ?? null,
    });
  }
  // Soonest to run out first.
  return lines.sort((a, b) => (a.weeksLeft ?? -1) - (b.weeksLeft ?? -1) || b.perWeek - a.perWeek);
}
