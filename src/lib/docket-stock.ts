import "server-only";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "./db";
import { type DocketStockStatus, deliveryDockets, type GoodsLine, orders, salesOrders, shippedInvoices } from "./db/schema";
import { reportError } from "./report-error";
import { takeOffShipped, type ShippedInvoiceIn } from "./shipped-stock";

// Paper invoices from the old system go out with the driver who photographed them, so their goods
// come off stock the moment they go on the route, the same way as on Inventory → Shipped invoices
// (matched by name, or as the office matched that name before; once per invoice number). An
// invoice with a line that can't be matched for sure isn't taken off in part: it waits for the
// office to pick the product. Orders from this system are left alone: their stock was reserved
// when they were placed.

/** This system's own order and invoice numbers (FP- before they were renamed). */
const OWN_NUMBER = /^(SO|INV|FP)-\d+$/;

/** Waiting invoices older than this aren't asked about any more (a stocktake will have counted them). */
export const WAITING_DAYS = 30;

const clean = (n: string | null | undefined) => n?.replace(/\s+/g, "").toUpperCase() || null;

type DocketRow = { id: string; customerName: string | null; goods: GoodsLine[] };

const asInvoice = (d: DocketRow, number: string): ShippedInvoiceIn => ({
  number,
  customer: d.customerName,
  goods: d.goods.map((g) => ({ name: g.name, qty: g.qty, unit: g.unit, per: g.per ?? null })),
});

/**
 * Takes the goods on these dockets (just put on a route) off stock. Each docket is marked: taken,
 * waiting (for the office), or own (an order from this system). Dockets marked before are skipped.
 */
export async function takeOffDocketStock(db: DB, docketIds: string[], by: string | null): Promise<Record<string, DocketStockStatus>> {
  if (!docketIds.length) return {};
  const rows = await db
    .select({
      id: deliveryDockets.id,
      orderNumber: deliveryDockets.orderNumber,
      read: deliveryDockets.read,
      goods: deliveryDockets.goods,
      customerName: deliveryDockets.customerName,
      orderId: deliveryDockets.orderId,
      deliveryNumber: orders.orderNumber,
    })
    .from(deliveryDockets)
    .leftJoin(orders, eq(orders.id, deliveryDockets.orderId))
    .where(and(inArray(deliveryDockets.id, docketIds), isNull(deliveryDockets.stockStatus)));
  if (!rows.length) return {};

  const orderIds = rows.map((r) => r.orderId).filter((x): x is string => !!x);
  const ownDeliveries = new Set(
    orderIds.length ? (await db.select({ id: salesOrders.deliveryOrderId }).from(salesOrders).where(inArray(salesOrders.deliveryOrderId, orderIds))).map((r) => r.id) : [],
  );

  const status: Record<string, DocketStockStatus> = {};
  const ref: Record<string, string | null> = {};
  const toCheck: { d: DocketRow; number: string }[] = [];
  for (const r of rows) {
    // The number on the paper: as read (or corrected by the driver), else the delivery's own.
    const number = clean(r.orderNumber) ?? clean(r.read?.invoiceNumber) ?? clean(r.deliveryNumber);
    ref[r.id] = number;
    const own = (r.orderId && ownDeliveries.has(r.orderId)) || [number, clean(r.read?.salesOrderNumber), clean(r.deliveryNumber)].some((n) => n && OWN_NUMBER.test(n));
    if (own) status[r.id] = "own";
    // Nothing read off the photo, or no number to keep it from coming off twice: the office looks at it.
    else if (!number || !r.goods?.length) status[r.id] = "waiting";
    else toCheck.push({ d: { id: r.id, customerName: r.customerName, goods: r.goods }, number });
  }

  if (toCheck.length) {
    try {
      // One invoice per number (the same paper photographed twice comes off once).
      const byNumber = new Map<string, DocketRow>();
      for (const { d, number } of toCheck) if (!byNumber.has(number)) byNumber.set(number, d);
      const invoices = [...byNumber].map(([number, d]) => asInvoice(d, number));
      const preview = await takeOffShipped(db, invoices, {}, { apply: false, by });
      const sure = new Set(preview.invoices.filter((i) => !i.done && !i.lines.some((l) => l.error)).map((i) => i.number));
      const before = new Set(preview.invoices.filter((i) => i.done === "before").map((i) => i.number));
      if (sure.size) await takeOffShipped(db, invoices.filter((i) => sure.has(i.number)), {}, { apply: true, by });
      for (const { d, number } of toCheck) status[d.id] = sure.has(number) || before.has(number) ? "taken" : "waiting";
    } catch (err) {
      // Never holds up the driver: what couldn't be worked out waits for the office.
      for (const { d } of toCheck) status[d.id] = "waiting";
      await reportError(err, { area: "Driver invoice stock", detail: toCheck.map((c) => c.number).join(", ") });
    }
  }

  for (const [id, s] of Object.entries(status))
    await db.update(deliveryDockets).set({ stockStatus: s, stockRef: ref[id] }).where(and(eq(deliveryDockets.id, id), isNull(deliveryDockets.stockStatus)));
  return status;
}

/** Waiting dockets whose invoice has since been taken off (here or from its PDF) are done. */
export async function settleWaitingDockets(db: DB) {
  await db
    .update(deliveryDockets)
    .set({ stockStatus: "taken" })
    .where(and(eq(deliveryDockets.stockStatus, "waiting"), inArray(deliveryDockets.stockRef, db.select({ n: shippedInvoices.invoiceNumber }).from(shippedInvoices))));
}

const waitingWhere = () =>
  and(
    eq(deliveryDockets.stockStatus, "waiting"),
    gt(deliveryDockets.addedAt, sql`now() - interval '${sql.raw(String(WAITING_DAYS))} days'`),
    sql`not exists (select 1 from ${shippedInvoices} s where s.invoice_number = ${deliveryDockets.stockRef})`,
  );

export type WaitingDocket = ShippedInvoiceIn & { docketId: string; date: string };

/** Driver invoices whose goods are still to come off stock, newest first, for the office to match. */
export async function waitingDockets(db: DB): Promise<WaitingDocket[]> {
  const rows = await db
    .select({ id: deliveryDockets.id, date: deliveryDockets.deliveryDate, ref: deliveryDockets.stockRef, customerName: deliveryDockets.customerName, goods: deliveryDockets.goods })
    .from(deliveryDockets)
    .where(waitingWhere())
    .orderBy(desc(deliveryDockets.addedAt))
    .limit(300);
  const seen = new Set<string>();
  const out: WaitingDocket[] = [];
  for (const r of rows) {
    // Without a number it can't be kept from coming off twice: it's listed, but not taken off here.
    const number = r.ref ?? "";
    if (number && seen.has(number)) continue;
    if (number) seen.add(number);
    out.push({ docketId: r.id, date: r.date, number, customer: r.customerName, goods: (r.goods ?? []).map((g) => ({ name: g.name, qty: g.qty, unit: g.unit, per: g.per ?? null })) });
  }
  return out;
}

/** Waiting dockets the office leaves out (nothing to take off, or counted already), with any others for the same invoice. */
export async function leaveOutDockets(db: DB, docketIds: string[]) {
  if (!docketIds.length) return 0;
  const refs = (await db.select({ ref: deliveryDockets.stockRef }).from(deliveryDockets).where(inArray(deliveryDockets.id, docketIds))).map((r) => r.ref).filter((r): r is string => !!r);
  const done = await db
    .update(deliveryDockets)
    .set({ stockStatus: "left_out" })
    .where(and(eq(deliveryDockets.stockStatus, "waiting"), refs.length ? or(inArray(deliveryDockets.id, docketIds), inArray(deliveryDockets.stockRef, refs)) : inArray(deliveryDockets.id, docketIds)))
    .returning({ id: deliveryDockets.id });
  return done.length;
}
