import "server-only";
import { and, asc, desc, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { mondayOf, shiftDate } from "./dates";
import type { DB } from "./db";
import { customerReturnItems, customerReturns, customers, inventoryMovements, products, salesOrderItems, salesOrders } from "./db/schema";
import { invoiceNo } from "./doc-numbers";
import { invoiceDaySql } from "./invoices";
import { startOfDayIn } from "./time";
import { cartonSize, formatCartons, perCarton } from "./stock-units";

// How much of each product was sold in a period. Like the Sales Report, a sale counts on its tax
// invoice's date, and cancelled and unconfirmed orders don't count. Quantities are in the unit the
// product is sold by today: lines from when it was sold another way (by the carton, or by the pack)
// are converted, since an order line keeps the unit it was ordered in.

type Sold = { unit: string; packSize: string };

const isCarton = (unit: string) => /^(carton|ctn)s?$/i.test(unit.trim());

/** An order line's quantity in the unit its product is sold by now. */
export function inUnitsOf(line: Sold & { qty: number }, product: Sold): number {
  const was = isCarton(line.unit);
  if (was === isCarton(product.unit)) return line.qty;
  const per = perCarton(line.packSize) ?? perCarton(product.packSize);
  if (!per) return line.qty;
  return was ? line.qty * per : line.qty / per;
}

/** A quantity to show: at most two decimals (packs sold of what's now a carton product). */
export const plainQty = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-AU", { maximumFractionDigits: 2 });

/** The same quantity in whole cartons and loose packs ("25 ctn + 3 pk"), for products sold by the pack in cartons; else null. */
export function inCartons(qty: number, product: Sold): string | null {
  const per = cartonSize(product.packSize, product.unit);
  return per && Number.isInteger(qty) && qty >= per ? formatCartons(qty, per) : null;
}

const live = () => and(ne(salesOrders.status, "cancelled"), eq(salesOrders.invoiceStatus, "final"));
const between = (from: string, to: string, tz: string) => and(live(), sql`${invoiceDaySql(tz)} >= ${from}`, sql`${invoiceDaySql(tz)} <= ${to}`);

export type ProductSold = { productId: string | null; sku: string; name: string; unit: string; packSize: string; qty: number; cents: number; invoices: number; customers: number };

/**
 * Every product sold in the period, biggest sales value first. With a search: the products whose
 * name, code or barcode has every word, also those that sold nothing (qty 0).
 */
export async function productsSold(db: DB, from: string, to: string, tz: string, search = ""): Promise<ProductSold[]> {
  const words = search.split(/\s+/).filter(Boolean).slice(0, 6);
  const has = (text: ReturnType<typeof sql>) => and(...words.map((w) => sql`${text} ilike ${`%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`));
  const catalogue = has(sql`(${products.name} || ' ' || ${products.sku} || ' ' || coalesce(${products.barcode}, ''))`);
  const onLine = has(sql`(${salesOrderItems.name} || ' ' || ${salesOrderItems.sku})`);
  const inPeriod = and(between(from, to, tz), words.length ? or(catalogue, onLine) : undefined);
  // A deleted product's lines have no product: they're told apart by the code on them.
  const key = sql<string>`coalesce(${salesOrderItems.productId}::text, 'sku:' || ${salesOrderItems.sku})`;
  const [sums, counts, matching] = await Promise.all([
    db
      .select({
        key,
        productId: salesOrderItems.productId,
        sku: sql<string>`max(coalesce(${products.sku}, ${salesOrderItems.sku}))`,
        name: sql<string>`max(coalesce(${products.name}, ${salesOrderItems.name}))`,
        unit: sql<string>`max(coalesce(${products.unit}, ${salesOrderItems.unit}))`,
        packSize: sql<string>`max(coalesce(${products.packSize}, ${salesOrderItems.packSize}))`,
        lineUnit: salesOrderItems.unit,
        linePackSize: salesOrderItems.packSize,
        qty: sql<number>`sum(${salesOrderItems.qty})::int`,
        cents: sql<number>`sum(${salesOrderItems.lineCents})::int`,
      })
      .from(salesOrderItems)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .leftJoin(products, eq(products.id, salesOrderItems.productId))
      .where(inPeriod)
      .groupBy(key, salesOrderItems.productId, salesOrderItems.unit, salesOrderItems.packSize),
    db
      .select({ key, invoices: sql<number>`count(distinct ${salesOrders.id})::int`, customers: sql<number>`count(distinct ${salesOrders.customerId})::int` })
      .from(salesOrderItems)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .leftJoin(products, eq(products.id, salesOrderItems.productId))
      .where(inPeriod)
      .groupBy(key),
    words.length ? db.select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, packSize: products.packSize }).from(products).where(catalogue).orderBy(asc(products.name)) : [],
  ]);
  const count = new Map(counts.map((c) => [c.key, c]));
  const out = new Map<string, ProductSold>();
  for (const r of sums) {
    const row = out.get(r.key) ?? { productId: r.productId, sku: r.sku, name: r.name, unit: r.unit, packSize: r.packSize, qty: 0, cents: 0, invoices: count.get(r.key)?.invoices ?? 0, customers: count.get(r.key)?.customers ?? 0 };
    row.qty += inUnitsOf({ qty: r.qty, unit: r.lineUnit, packSize: r.linePackSize }, row);
    row.cents += r.cents;
    out.set(r.key, row);
  }
  for (const p of matching) if (!out.has(p.id)) out.set(p.id, { productId: p.id, sku: p.sku, name: p.name, unit: p.unit, packSize: p.packSize, qty: 0, cents: 0, invoices: 0, customers: 0 });
  return [...out.values()].sort((a, b) => b.cents - a.cents || b.qty - a.qty || a.name.localeCompare(b.name));
}

export type ProductSaleLine = {
  day: string;
  orderId: string;
  invoice: string;
  customerId: string;
  customerCode: string;
  customer: string;
  /** In the product's unit today. */
  qty: number;
  cents: number;
};

/** One product's sales in the period: every invoice line (newest first), the period before it, returns, and the old system's invoices. */
export async function productSales(db: DB, productId: string, from: string, to: string, tz: string) {
  const [product] = await db
    .select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, packSize: products.packSize, stock: products.stock, active: products.active })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!product) return null;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const prevFrom = shiftDate(from, -days);
  const day = invoiceDaySql(tz);
  const [rows, returned, shipped, switches] = await Promise.all([
    db
      .select({
        day,
        orderId: salesOrders.id,
        number: salesOrders.number,
        customerId: customers.id,
        customerCode: customers.code,
        customer: customers.name,
        qty: salesOrderItems.qty,
        unit: salesOrderItems.unit,
        packSize: salesOrderItems.packSize,
        cents: salesOrderItems.lineCents,
      })
      .from(salesOrderItems)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(and(between(prevFrom, to, tz), eq(salesOrderItems.productId, productId)))
      .orderBy(desc(day), desc(salesOrders.number)),
    // Goods from these sales that have come back (checked in at the warehouse).
    db
      .select({ qty: sql<number>`sum(${customerReturnItems.receivedQty})::float8`, unit: salesOrderItems.unit, packSize: salesOrderItems.packSize })
      .from(customerReturnItems)
      .innerJoin(customerReturns, eq(customerReturns.id, customerReturnItems.customerReturnId))
      .innerJoin(salesOrderItems, eq(salesOrderItems.id, customerReturnItems.salesOrderItemId))
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
      .where(and(between(from, to, tz), eq(salesOrderItems.productId, productId), inArray(customerReturns.status, ["received", "completed"])))
      .groupBy(salesOrderItems.unit, salesOrderItems.packSize),
    // Taken off stock for invoices printed by the old system (lib/shipped-stock), by the day that was done.
    db
      .select({ qty: sql<number>`(-${inventoryMovements.qty})::float8`, at: inventoryMovements.createdAt, number: inventoryMovements.referenceNumber })
      .from(inventoryMovements)
      .where(
        and(
          eq(inventoryMovements.productId, productId),
          eq(inventoryMovements.movementType, "shipped"),
          gte(inventoryMovements.createdAt, startOfDayIn(tz, from)),
          lt(inventoryMovements.createdAt, startOfDayIn(tz, shiftDate(to, 1))),
        ),
      ),
    // When it changed between being counted in packs and in cartons (the notes saveProduct writes).
    db
      .select({ at: inventoryMovements.createdAt })
      .from(inventoryMovements)
      .where(and(eq(inventoryMovements.productId, productId), eq(inventoryMovements.movementType, "count"), or(sql`${inventoryMovements.note} like 'Sold by the carton from now%'`, sql`${inventoryMovements.note} like 'Counted in % from now%'`))),
  ]);
  const all = rows.map(({ number, unit, packSize, ...r }): ProductSaleLine => ({ ...r, invoice: invoiceNo(number), qty: inUnitsOf({ qty: r.qty, unit, packSize }, product) }));
  const lines = all.filter((l) => l.day >= from);
  const before = all.filter((l) => l.day < from);
  // The ledger has no unit: one counted before an odd number of changes was in the other one.
  const other = isCarton(product.unit) ? "packet" : "carton";
  const old = shipped.map((m) => ({ number: m.number, qty: inUnitsOf({ qty: m.qty, packSize: product.packSize, unit: switches.filter((s) => s.at > m.at).length % 2 ? other : product.unit }, product) }));
  return {
    product,
    lines,
    ...totals(lines),
    previous: totals(before),
    returnedQty: returned.reduce((t, r) => t + inUnitsOf({ ...r, qty: r.qty ?? 0 }, product), 0),
    oldSystem: { qty: old.reduce((t, m) => t + m.qty, 0), invoices: new Set(old.map((m) => m.number)).size },
  };
}

const totals = (lines: ProductSaleLine[]) => ({
  qty: lines.reduce((t, l) => t + l.qty, 0),
  cents: lines.reduce((t, l) => t + l.cents, 0),
  invoices: new Set(lines.map((l) => l.orderId)).size,
  customers: new Set(lines.map((l) => l.customerId)).size,
});

/** Who bought it, most first. */
export function buyersOf(lines: ProductSaleLine[]) {
  const by = new Map<string, ProductSaleLine[]>();
  for (const l of lines) by.set(l.customerId, [...(by.get(l.customerId) ?? []), l]);
  return [...by.values()]
    .map((ls) => ({ id: ls[0].customerId, name: ls[0].customer, code: ls[0].customerCode, ...totals(ls), last: ls.reduce((d, l) => (l.day > d ? l.day : d), "") }))
    .sort((a, b) => b.qty - a.qty || b.cents - a.cents);
}

export type Bucket = { from: string; to: string; qty: number; invoices: number };

/** The period cut into days, weeks (from Monday) or calendar months, whichever makes a readable chart, empty ones included. */
export function salesOverTime(lines: ProductSaleLine[], from: string, to: string): { by: "day" | "week" | "month"; buckets: Bucket[] } {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const by = days <= 31 ? "day" : days <= 184 ? "week" : "month";
  const start = (d: string) => (by === "day" ? d : by === "week" ? mondayOf(d) : `${d.slice(0, 7)}-01`);
  const next = (s: string) => (by === "day" ? shiftDate(s, 1) : by === "week" ? shiftDate(s, 7) : `${shiftDate(s, 31).slice(0, 7)}-01`);
  const sold = new Map<string, ProductSaleLine[]>();
  for (const l of lines) sold.set(start(l.day), [...(sold.get(start(l.day)) ?? []), l]);
  const buckets: Bucket[] = [];
  for (let s = start(from); s <= to; s = next(s)) {
    const end = shiftDate(next(s), -1);
    const t = totals(sold.get(s) ?? []);
    buckets.push({ from: s < from ? from : s, to: end > to ? to : end, qty: t.qty, invoices: t.invoices });
  }
  return { by, buckets };
}
