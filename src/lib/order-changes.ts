import { shiftDate } from "./dates";
import { startOfDayIn, todayIn } from "./time";

// Customers change their own order (add, take off, change quantities) until midnight at the end
// of the day they placed it, as long as nothing has been paid and the warehouse hasn't started on
// it. Client-safe: the order page uses the same rules to show the Change button.

/** The moment a customer can no longer change an order: midnight at the end of the day it was placed. */
export function changeDeadline(createdAt: Date, timeZone: string) {
  return startOfDayIn(timeZone, shiftDate(todayIn(timeZone, createdAt), 1));
}

export type ChangeableOrder = {
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  paidCents: number;
  fulfilment: string;
  createdAt: Date;
};

/**
 * Why the customer can't change this order themselves, or null while they still can.
 * `goodsMoving`: its delivery has left (dispatched, delivered or failed), not just planned.
 */
export function customerChangeBlocker(so: ChangeableOrder, goodsMoving: boolean, timeZone: string, now = new Date()): string | null {
  if (so.status === "cancelled") return "This order is cancelled.";
  if (so.status !== "confirmed" && so.status !== "pending") return "Please call us to change this order.";
  if (so.paymentStatus === "paid" || so.paidCents > 0) return "This order has been paid, so it can't be changed. Please call us if something needs fixing.";
  // Card orders are paid as they're placed: one still unpaid is waiting at the card step.
  if (so.paymentMethod === "card") return "Card orders can't be changed. Cancel it and order again instead.";
  if (so.fulfilment !== "new" || goodsMoving) return "We've started packing this order, so it can't be changed here. Please call us.";
  if (now.getTime() >= changeDeadline(so.createdAt, timeZone).getTime()) return "Orders can be changed until midnight on the day they're placed. Please call us to change this one.";
  return null;
}

/** "3h 20m" or "12m" left until `until`; null once it has passed. */
export function timeLeft(until: Date, now = new Date()) {
  const min = Math.floor((until.getTime() - now.getTime()) / 60_000);
  if (min < 0) return null;
  const h = Math.floor(min / 60);
  return h ? `${h}h ${min % 60}m` : `${min}m`;
}
