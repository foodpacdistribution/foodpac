import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { siteInfo } from "@/app/(site)/site-info";
import { CUSTOMER_RETURN_REASON } from "./customer-return-labels";
import { createCustomerReturn, orderReturnBlocker, returnableOrderLines } from "./customer-returns";
import { shiftDate } from "./dates";
import { type DB, getDb } from "./db";
import { customerReturns, customers, type CustomerReturnReason, deliveryEvents, orders, products, routeStops, salesOrders } from "./db/schema";
import { esc, layout, officeEmail, rows, sendEmail } from "./email";
import { aud, GST_RATE } from "./money";
import { customerEmail, shopTag } from "./notify";
import { getSettings, UserError } from "./planning";
import { toCents } from "./purchasing/labels";
import { emailSiteUrl } from "./site-url";
import { todayIn } from "./time";

// Customers asking online to send goods back, by the published returns policy (legal-content): a
// change of mind within 7 days of delivery and not for frozen goods; something wrong, damaged or
// faulty, whenever they tell us here within 30 days (later, they contact us: their rights don't end).
// The office says yes or no first; the goods and the money then go as any return's do.

export const MIND_DAYS = 7;
export const FAULT_DAYS = 30;
const CHANGE_OF_MIND: CustomerReturnReason[] = ["ordered_by_mistake", "no_longer_needed"];
const FROZEN = "Frozen food";

export type ReturnRequest = { reason: string; resolution: "refund" | "credit"; notes: string; lines: { salesOrderItemId: string; qty: number }[] };

/** The day an order was delivered, or null. */
async function deliveredOn(db: DB, deliveryOrderId: string | null, timezone: string) {
  if (!deliveryOrderId) return null;
  const [o] = await db.select({ status: orders.status, date: orders.deliveryDate }).from(orders).where(eq(orders.id, deliveryOrderId)).limit(1);
  if (o?.status !== "delivered") return null;
  const [ev] = await db.select({ at: sql<string | null>`max(${deliveryEvents.createdAt})::text` }).from(deliveryEvents).where(and(eq(deliveryEvents.orderId, deliveryOrderId), eq(deliveryEvents.type, "delivered")));
  const [stop] = await db.select({ at: sql<string | null>`max(${routeStops.completedAt})::text` }).from(routeStops).where(and(eq(routeStops.orderId, deliveryOrderId), eq(routeStops.status, "delivered")));
  const at = ev?.at ?? stop?.at;
  return at ? todayIn(timezone, new Date(at)) : o.date;
}

/** What a customer may still ask to send back of an order, and until when; null when it isn't delivered, or it's too long ago. */
export async function returnOptions(db: DB, so: typeof salesOrders.$inferSelect, now = new Date()) {
  if (await orderReturnBlocker(db, so)) return null;
  const s = await getSettings(db);
  const on = await deliveredOn(db, so.deliveryOrderId, s.timezone);
  if (!on) return null;
  const today = todayIn(s.timezone, now);
  if (today > shiftDate(on, FAULT_DAYS)) return null;
  const lines = (await returnableOrderLines(db, so.id)).filter((l) => l.returnable > 0);
  if (!lines.length) return null;
  const ids = lines.flatMap((l) => (l.productId ? [l.productId] : []));
  const frozen = new Set(ids.length ? (await db.select({ id: products.id }).from(products).where(and(inArray(products.id, ids), eq(products.category, FROZEN)))).map((p) => p.id) : []);
  return {
    /** Change of mind is still open, and its last day. */
    mind: today <= shiftDate(on, MIND_DAYS),
    mindUntil: shiftDate(on, MIND_DAYS),
    /** Money back needs money paid; before that, credit comes off what they owe. */
    canRefund: so.paymentStatus === "paid",
    lines: lines.map((l) => ({ id: l.id, name: l.name, sku: l.sku, unit: l.unit, returnable: l.returnable, unitCents: Math.round(l.unitPriceCents * (1 + (l.gst ? GST_RATE : 0))), frozen: !!l.productId && frozen.has(l.productId) })),
  };
}

/** A customer's own request for their own order. The office is emailed. */
export async function askForReturn(db: DB, a: { customerId: string; userId: string; salesOrderId: string; request: ReturnRequest }, now = new Date()) {
  const [so] = /^[0-9a-f-]{36}$/i.test(a.salesOrderId) ? await db.select().from(salesOrders).where(and(eq(salesOrders.id, a.salesOrderId), eq(salesOrders.customerId, a.customerId))).limit(1) : [];
  if (!so) throw new UserError("Order not found.");
  const q = a.request;
  if (!Object.hasOwn(CUSTOMER_RETURN_REASON, q.reason)) throw new UserError("Choose why it's coming back.");
  if (q.resolution !== "refund" && q.resolution !== "credit") throw new UserError("Choose how you'd like to be paid back.");
  const reason = q.reason as CustomerReturnReason;
  const may = await returnOptions(db, so, now);
  if (!may) throw new UserError("This order can't be returned online any more. Please contact us.");
  const lines = (Array.isArray(q.lines) ? q.lines : []).slice(0, 300).filter((l) => l && Number(l.qty) > 0).map((l) => ({ salesOrderItemId: String(l.salesOrderItemId), qty: Number(l.qty) }));
  const mind = CHANGE_OF_MIND.includes(reason);
  if (mind && !may.mind) throw new UserError(`A change of mind is within ${MIND_DAYS} days of delivery. If something is wrong with the goods, choose that instead.`);
  if (mind && lines.some((l) => may.lines.find((x) => x.id === l.salesOrderItemId)?.frozen)) throw new UserError("Frozen goods can't come back for a change of mind.");
  const notes = String(q.notes ?? "").trim().slice(0, 1000) || null;
  if (!mind && !notes) throw new UserError("Tell us what's wrong with it.");
  const r = await createCustomerReturn(db, a.userId, { salesOrderId: so.id, reason, resolution: q.resolution, notes, lines }, true);
  const to = officeEmail();
  if (to) {
    const [c] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, a.customerId)).limit(1);
    const url = `${emailSiteUrl()}/admin/customer-returns/${r.id}`;
    const facts: [string, string][] = [["Customer", c?.name ?? ""], ["Order", so.number], ["Why", CUSTOMER_RETURN_REASON[reason]], ["Wants", q.resolution === "refund" ? "Money back" : "Store credit"], ["Value", aud(toCents(r.total))], ...(notes ? ([["They say", notes]] as [string, string][]) : [])];
    await sendEmail({
      to,
      subject: `Return asked for: ${c?.name} · ${so.number} · ${aud(toCents(r.total))}`,
      html: layout({ preview: `${c?.name} would like to send goods back`, heading: "A customer asked to return goods", body: rows(facts.map(([k, v]) => [k, esc(v)])), button: { label: "Answer it", url } }),
      text: [...facts.map(([k, v]) => `${k}: ${v}`), "", url].join("\n"),
    });
  }
  return r;
}

/** Yes: it's now waiting for the goods. No: it's closed, with why. */
export async function answerReturnRequest(db: DB, id: string, yes: boolean, note: string | null) {
  const [r] = await db
    .update(customerReturns)
    .set({ status: yes ? "requested" : "cancelled", answer: note })
    .where(and(eq(customerReturns.id, id), eq(customerReturns.status, "asked")))
    .returning();
  if (!r) throw new UserError("This has been answered already.");
  return r;
}

/** Tells the customer what the office said. */
export async function returnAnswered(id: string) {
  const db = await getDb();
  const [row] = await db.select({ r: customerReturns, number: salesOrders.number }).from(customerReturns).innerJoin(salesOrders, eq(salesOrders.id, customerReturns.salesOrderId)).where(eq(customerReturns.id, id)).limit(1);
  if (!row) return;
  const to = await customerEmail(db, row.r.customerId);
  if (!to) return;
  const yes = row.r.status !== "cancelled";
  const mind = CHANGE_OF_MIND.includes(row.r.reason);
  const url = `${emailSiteUrl()}/portal/orders/${row.r.salesOrderId}`;
  const lead = yes
    ? `We can take back the goods from order ${row.number}. ${mind ? "Please keep them unopened and packed. " : ""}Once we've checked them in, ${row.r.resolution === "refund" ? "your money goes back to the way you paid" : "the value goes on your store credit"}. 我们同意您的退货，${mind ? "请保持原包装未开封，" : ""}验收后会${row.r.resolution === "refund" ? "原路退款" : "存入您的余额"}。`
    : `We can't take back the goods from order ${row.number}. 很抱歉，此订单的退货申请未通过。`;
  await sendEmail({
    to,
    subject: `${yes ? "Return approved" : "About your return"} · ${row.r.returnNumber}${await shopTag(db, row.r.customerId)}`,
    html: layout({ site: siteInfo(await getSettings(db)), preview: lead, heading: yes ? "You can send it back" : "About your return", body: `<p style="margin:0">${esc(lead)}</p>${row.r.answer ? `<p style="margin:12px 0 0">${esc(row.r.answer).replace(/\n/g, "<br>")}</p>` : ""}`, button: { label: "View the order", url } }),
    text: [lead, ...(row.r.answer ? ["", row.r.answer] : []), "", url].join("\n"),
  });
}
