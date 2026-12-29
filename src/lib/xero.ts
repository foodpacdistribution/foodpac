import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "./db";
import { customers, salesOrderItems, salesOrders } from "./db/schema";
import { UserError } from "./planning";
import { invoiceNo } from "./doc-numbers";
import { invoiceDay, invoiceDaySql } from "./invoices";
import { taxableDiscount } from "./order-totals";
import { type XeroInvoice, xeroBlocker, xeroCsv } from "./xero-csv";

// Final invoices for the bookkeeper's Xero. Each goes into one export file and is marked, so it
// can't go over twice; a file that wasn't imported after all can be undone. Payments aren't
// exported: Xero matches those from the bank feed.

/** Exported before the invoice was last issued or changed: Xero has an old copy. */
const outOfDate = () => sql`${salesOrders.xeroExportedAt} < greatest(${salesOrders.invoicedAt}, ${salesOrders.invoiceChangedAt})`;

/** Invoices in one file: at most two lines each, so 400 lines. (Guides put Xero's limit at about 500; unconfirmed.) */
export const XERO_BATCH = 200;

export type XeroRange = { from?: string; to?: string };

/** Final invoices that haven't gone to Xero, issued in this range (whole days, business time). */
const waiting = ({ from, to }: XeroRange, timeZone: string): SQL | undefined =>
  and(
    eq(salesOrders.invoiceStatus, "final"),
    ne(salesOrders.status, "cancelled"),
    isNotNull(salesOrders.invoicedAt),
    isNull(salesOrders.xeroExportedAt),
    // By the date on the invoice.
    from ? sql`${invoiceDaySql(timeZone)} >= ${from}` : undefined,
    to ? sql`${invoiceDaySql(timeZone)} <= ${to}` : undefined,
  );

export type XeroRow = XeroInvoice & { id: string; blocked: string | null };

async function read(db: DB, where: SQL | undefined, timeZone: string): Promise<XeroRow[]> {
  const found = await db
    .select({ so: salesOrders, contact: customers.name, email: customers.email })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(where)
    .orderBy(asc(invoiceDaySql(timeZone)), asc(salesOrders.number));
  if (!found.length) return [];
  const sums = await db
    .select({
      id: salesOrderItems.salesOrderId,
      taxable: sql<number>`coalesce(sum(${salesOrderItems.lineCents}) filter (where ${salesOrderItems.gst}), 0)::int`,
      free: sql<number>`coalesce(sum(${salesOrderItems.lineCents}) filter (where not ${salesOrderItems.gst}), 0)::int`,
    })
    .from(salesOrderItems)
    .where(inArray(salesOrderItems.salesOrderId, found.map((r) => r.so.id)))
    .groupBy(salesOrderItems.salesOrderId);
  const sum = new Map(sums.map((s) => [s.id, s]));
  return found.map(({ so, contact, email }) => {
    // A promotion code's discount comes off the goods, shared between those with GST and those without.
    const goods = { taxableCents: sum.get(so.id)?.taxable ?? 0, freeCents: sum.get(so.id)?.free ?? 0 };
    const offTaxable = taxableDiscount({ subtotalCents: goods.taxableCents + goods.freeCents, taxableCents: goods.taxableCents, discountCents: so.discountCents });
    const i: XeroInvoice = {
      number: invoiceNo(so.number),
      contact,
      email,
      issued: invoiceDay(so, timeZone),
      due: so.dueDate,
      // GST is charged on delivery too.
      taxableCents: goods.taxableCents - offTaxable + so.deliveryFeeCents,
      freeCents: goods.freeCents - (so.discountCents - offTaxable),
      gstCents: so.gstCents,
      totalCents: so.totalCents,
      creditCents: so.creditAppliedCents,
    };
    return { ...i, id: so.id, blocked: xeroBlocker(i) };
  });
}

/** What's waiting to go to Xero, oldest first; `ready` can be exported, `blocked` have to be entered by hand. */
export async function xeroWaiting(db: DB, range: XeroRange, timeZone: string) {
  const rows = await read(db, waiting(range, timeZone), timeZone);
  return { ready: rows.filter((r) => !r.blocked), blocked: rows.filter((r) => r.blocked) };
}

/**
 * Makes an export file from these invoices and marks them. Only the ones still waiting are taken,
 * in one statement, so two people exporting at once can't both send the same invoice.
 */
export async function exportToXero(db: DB, ids: string[], account: string, timeZone: string, now = new Date()) {
  if (!ids.length) throw new UserError("There are no invoices to export.");
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const some = ids.slice(0, XERO_BATCH);
    const ready = (await read(tx, and(inArray(salesOrders.id, some), waiting({}, timeZone)), timeZone)).filter((r) => !r.blocked);
    const claimed = ready.length
      ? await tx
          .update(salesOrders)
          .set({ xeroExportedAt: now })
          .where(and(inArray(salesOrders.id, ready.map((r) => r.id)), waiting({}, timeZone)))
          .returning({ id: salesOrders.id })
      : [];
    const mine = new Set(claimed.map((c) => c.id));
    const rows = ready.filter((r) => mine.has(r.id));
    if (!rows.length) throw new UserError("These invoices have already been exported. Reload the page.");
    return { count: rows.length, csv: xeroCsv(rows, account) };
  });
}

/** Marks invoices as in Xero without a file: the ones the bookkeeper entered before the export existed, or by hand. */
export async function markInXero(db: DB, ids: string[], now = new Date()) {
  if (!ids.length) return 0;
  const rows = await db
    .update(salesOrders)
    .set({ xeroExportedAt: now })
    .where(
      and(
        inArray(salesOrders.id, ids),
        eq(salesOrders.invoiceStatus, "final"),
        ne(salesOrders.status, "cancelled"),
        or(isNull(salesOrders.xeroExportedAt), outOfDate()),
      ),
    )
    .returning({ id: salesOrders.id });
  return rows.length;
}

/** The latest exports (each is the invoices marked at one moment), newest first. */
export async function xeroBatches(db: DB, limit = 10) {
  const rows = await db
    .select({ at: salesOrders.xeroExportedAt, invoices: sql<number>`count(*)::int`, totalCents: sql<string>`sum(${salesOrders.totalCents})` })
    .from(salesOrders)
    .where(isNotNull(salesOrders.xeroExportedAt))
    .groupBy(salesOrders.xeroExportedAt)
    .orderBy(desc(salesOrders.xeroExportedAt))
    .limit(limit);
  return rows.map((r) => ({ at: r.at!, invoices: r.invoices, totalCents: Number(r.totalCents) }));
}

/** An export's file again. Invoices reopened or cancelled since are left out. */
export async function xeroBatchCsv(db: DB, at: Date, account: string, timeZone: string) {
  const rows = await read(db, and(eq(salesOrders.xeroExportedAt, at), eq(salesOrders.invoiceStatus, "final"), ne(salesOrders.status, "cancelled")), timeZone);
  const ready = rows.filter((r) => !r.blocked);
  if (!ready.length) throw new UserError("Nothing from this export is left to download.");
  return { count: ready.length, csv: xeroCsv(ready, account) };
}

/** Puts an export's invoices back on the waiting list: the file was never imported. */
export async function undoXeroBatch(db: DB, at: Date) {
  return (await db.update(salesOrders).set({ xeroExportedAt: null }).where(eq(salesOrders.xeroExportedAt, at)).returning({ id: salesOrders.id })).length;
}

/** Invoices that changed here after they went to Xero, so Xero has to be changed by hand. */
export async function xeroToFix(db: DB) {
  const rows = await db
    .select({ id: salesOrders.id, number: salesOrders.number, customer: customers.name, status: salesOrders.status, invoiceStatus: salesOrders.invoiceStatus, totalCents: salesOrders.totalCents })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(isNotNull(salesOrders.xeroExportedAt), or(eq(salesOrders.status, "cancelled"), eq(salesOrders.invoiceStatus, "proforma"), outOfDate())))
    .orderBy(asc(salesOrders.number));
  return rows.map((r) => ({
    id: r.id,
    number: invoiceNo(r.number),
    customer: r.customer,
    totalCents: r.totalCents,
    what: r.status === "cancelled" ? ("cancelled" as const) : r.invoiceStatus === "proforma" ? ("reopened" as const) : ("changed" as const),
  }));
}

/** Xero has been corrected for this invoice: a cancelled one is done with, a changed one is up to date. */
export async function xeroFixed(db: DB, id: string, now = new Date()) {
  const [so] = await db.select({ status: salesOrders.status, invoiceStatus: salesOrders.invoiceStatus }).from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so) throw new UserError("Order not found.");
  if (so.status === "cancelled") await db.update(salesOrders).set({ xeroExportedAt: null }).where(eq(salesOrders.id, id));
  else if (so.invoiceStatus === "proforma") throw new UserError("This order isn't confirmed, so it has no tax invoice.");
  else await markInXero(db, [id], now);
}
