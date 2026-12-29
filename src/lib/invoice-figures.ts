import type { salesOrderItems, salesOrders } from "./db/schema";
import { amountDue, GST_RATE } from "./money";
import { asSold } from "./stock-units";

type Order = Pick<typeof salesOrders.$inferSelect, "subtotalCents" | "discountCents" | "promoCode" | "gstCents" | "deliveryFeeCents" | "totalCents" | "creditAppliedCents" | "paidCents" | "paymentStatus" | "status">;
type Item = typeof salesOrderItems.$inferSelect;

/** What an invoice shows for its lines and totals, shared by the printed sheet and the PDF so the two can't disagree. */
export function invoiceFigures(so: Order, items: Item[]) {
  const lines = items.map((it) => ({ it, sold: asSold(it), taxCents: it.gst ? Math.round(it.lineCents * GST_RATE) : 0 }));
  const gstFreeCents = items.filter((it) => !it.gst).reduce((t, it) => t + it.lineCents, 0);
  const cancelled = so.status === "cancelled";
  const dueCents = cancelled || so.paymentStatus !== "unpaid" ? 0 : amountDue(so);
  const totals: { label: string; cents: number; strong?: boolean }[] = [
    { label: "Sub Total", cents: so.subtotalCents },
    // Part of the subtotal, shown so it's clear which of it carries no GST.
    ...(gstFreeCents ? [{ label: "(includes GST free)", cents: gstFreeCents }] : []),
    ...(so.discountCents ? [{ label: `Promo code ${so.promoCode ?? ""}`.trim(), cents: -so.discountCents }] : []),
    ...(so.deliveryFeeCents ? [{ label: "Delivery", cents: so.deliveryFeeCents }] : []),
    { label: "GST (10%)", cents: so.gstCents },
    { label: "Invoice Amount", cents: so.totalCents, strong: true },
    ...(so.creditAppliedCents ? [{ label: "Paid with store credit", cents: -so.creditAppliedCents }] : []),
    ...(so.paidCents ? [{ label: "Payments received", cents: -so.paidCents }] : []),
    ...(cancelled ? [] : [{ label: so.paymentStatus === "paid" ? "Amount Due (paid in full)" : "Amount Due", cents: dueCents, strong: true }]),
  ];
  return { lines, totals, dueCents };
}
