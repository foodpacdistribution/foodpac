import "server-only";
import { eq } from "drizzle-orm";
import type { DB } from "./db";
import { type SalesOrderEventKind, salesOrderEvents, salesOrderItems, salesOrders } from "./db/schema";
import { reportError } from "./report-error";

/**
 * Notes in an order's history what was done to it and by whom. A note that can't be written is
 * reported, never in the way: the change itself has already gone through.
 */
export async function logOrder(db: DB, ids: string | string[], userId: string | null, kind: SalesOrderEventKind, detail?: string | null) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  if (!list.length) return;
  try {
    await db.insert(salesOrderEvents).values(list.map((salesOrderId) => ({ salesOrderId, userId, kind, detail: detail ? detail.slice(0, 500) : null })));
  } catch (err) {
    console.error(err);
    await reportError(err, { area: "Order history", detail: `${kind} on ${list.length} order(s)` });
  }
}

type Snapshot = { deliveryDate: string; totalCents: number; address: string; lines: { sku: string; name: string; qty: number; unitPriceCents: number }[] };

const money = (c: number) => `$${(c / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What an edit changed, in a line: lines added, taken off or changed, the day, the address, the total. Null when nothing did. */
export function editSummary(before: Snapshot, after: Snapshot | null): string | null {
  if (!after) return null;
  const parts: string[] = [];
  const was = new Map(before.lines.map((l) => [l.sku, l]));
  const now = new Map(after.lines.map((l) => [l.sku, l]));
  for (const l of after.lines) {
    const o = was.get(l.sku);
    if (!o) parts.push(`+ ${l.name} × ${l.qty}`);
    else {
      if (o.qty !== l.qty) parts.push(`${l.name} ${o.qty} → ${l.qty}`);
      if (o.unitPriceCents !== l.unitPriceCents) parts.push(`${l.name} ${money(o.unitPriceCents)} → ${money(l.unitPriceCents)}`);
    }
  }
  for (const o of before.lines) if (!now.has(o.sku)) parts.push(`− ${o.name}`);
  if (before.deliveryDate !== after.deliveryDate) parts.push(`delivery ${before.deliveryDate} → ${after.deliveryDate}`);
  if (before.address !== after.address) parts.push(`address ${after.address}`);
  if (before.totalCents !== after.totalCents) parts.push(`total ${money(before.totalCents)} → ${money(after.totalCents)}`);
  return parts.length ? parts.join(" · ") : null;
}

/** An order's day, total and lines, to say in its history what an edit changed (with editSummary). */
export async function orderSnapshot(db: DB, id: string): Promise<Snapshot | null> {
  const [so] = await db.select({ deliveryDate: salesOrders.deliveryDate, totalCents: salesOrders.totalCents, address: salesOrders.address }).from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so) return null;
  const lines = await db.select({ sku: salesOrderItems.sku, name: salesOrderItems.name, qty: salesOrderItems.qty, unitPriceCents: salesOrderItems.unitPriceCents }).from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, id));
  return { ...so, lines };
}
