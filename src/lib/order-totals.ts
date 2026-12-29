import { GST_RATE } from "./money";

// Totals for orders staff enter by hand, shared by the form's live preview and the server, so the
// two can't disagree. Same rules as the shop: GST on taxable lines and on delivery, after any
// promotion code has come off the goods.

export type TotalLine = { qty: number; unitPriceCents: number; gst: boolean };

/**
 * GST on an order. A discount comes off the goods before GST; when some of them carry no GST, it's
 * shared between the two in proportion, so GST is charged on what's really paid for the taxable ones.
 */
export function gstFor(o: { subtotalCents: number; taxableCents: number; discountCents: number; deliveryFeeCents: number }) {
  return Math.round((o.taxableCents - taxableDiscount(o) + o.deliveryFeeCents) * GST_RATE);
}

/** The part of a discount that falls on the goods with GST. */
export function taxableDiscount(o: { subtotalCents: number; taxableCents: number; discountCents: number }) {
  return o.subtotalCents > 0 ? Math.round((o.discountCents * o.taxableCents) / o.subtotalCents) : 0;
}

export function orderTotals(lines: TotalLine[], deliveryFeeCents: number, discount = 0) {
  const subtotalCents = lines.reduce((t, l) => t + l.qty * l.unitPriceCents, 0);
  const taxableCents = lines.filter((l) => l.gst).reduce((t, l) => t + l.qty * l.unitPriceCents, 0);
  const discountCents = Math.min(discount, subtotalCents);
  const gstCents = gstFor({ subtotalCents, taxableCents, discountCents, deliveryFeeCents });
  return { subtotalCents, discountCents, deliveryFeeCents, gstCents, totalCents: subtotalCents - discountCents + deliveryFeeCents + gstCents };
}

/** What a promotion code takes off: a percentage of the goods, or an amount (never more than the goods). */
export function promoDiscount(p: { percentBp: number | null; amountCents: number | null }, subtotalCents: number) {
  return Math.min(subtotalCents, p.percentBp !== null ? Math.round((subtotalCents * p.percentBp) / 10_000) : (p.amountCents ?? 0));
}

/** An order's discount once its goods come to `subtotalCents`: the same percentage of them, or the same amount. */
export const discountAfterChange = (so: { promoPercentBp: number | null; discountCents: number }, subtotalCents: number) =>
  promoDiscount({ percentBp: so.promoPercentBp, amountCents: so.discountCents }, subtotalCents);

/** The shop's delivery fee for this subtotal: free above the threshold. */
export function defaultDeliveryFee(subtotalCents: number, s: { deliveryFeeCents: number; freeDeliveryOverCents: number }) {
  return subtotalCents === 0 || (s.freeDeliveryOverCents > 0 && subtotalCents >= s.freeDeliveryOverCents) ? 0 : s.deliveryFeeCents;
}

/** How many of a line will have to wait for stock: what's asked for beyond what this order can still take. */
export function waitingFor(qty: number, available: number) {
  return Math.max(0, qty - Math.max(0, available));
}
