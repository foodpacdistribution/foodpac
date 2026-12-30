// Client-safe money helpers. Amounts are integer cents; shop prices are ex GST.

export const GST_RATE = 0.1;

export function aud(cents: number | null | undefined) {
  if (cents === null || cents === undefined) return "—";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(cents / 100);
}

/** "12.50" → 1250. Returns null for anything that isn't a non-negative amount. */
export function parseDollars(v: string | null | undefined): number | null {
  const s = String(v ?? "").replace(/[$,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

export const PAYMENT_TERMS_LABEL = { prepay: "Pay up front", net7: "Invoice · 7 days", net14: "Invoice · 14 days", net30: "Invoice · 30 days" } as const;

export const PAYMENT_METHOD_LABEL = { card: "Credit / debit card", bank_transfer: "Bank transfer", invoice: "Pay by invoice" } as const;

export const SALE_PAYMENT_METHOD = { bank_transfer: "Bank transfer", cash: "Cash", cheque: "Cheque", card: "Card", other: "Other" } as const;

/** What's left to pay on an unpaid order: its total less store credit used and payments received. */
export const amountDue = (so: { totalCents: number; creditAppliedCents: number; paidCents: number }) => Math.max(0, so.totalCents - so.creditAppliedCents - so.paidCents);

/**
 * A card order nobody has paid yet: only Stripe can take the money for it. One that was paid and has
 * been changed to cost more isn't: the difference is owed like on any other order.
 */
export const awaitingCard = (so: { paymentMethod: string; paymentStatus: string; paidCents: number }) => so.paymentMethod === "card" && so.paymentStatus !== "paid" && so.paidCents === 0;

/** Still owed, but some of it has been received. */
export const isPartPaid = (so: { paymentStatus: string; paidCents: number }) => so.paymentStatus === "unpaid" && so.paidCents > 0;

export const PAYMENT_STATUS = {
  unpaid: { label: "Awaiting payment", tone: "amber" },
  paid: { label: "Paid", tone: "green" },
  failed: { label: "Payment failed", tone: "red" },
  refunded: { label: "Refunded", tone: "slate" },
} as const;

export const SALES_STATUS = {
  pending: { label: "Pending payment", tone: "slate" },
  confirmed: { label: "Confirmed", tone: "blue" },
  back_order: { label: "Waiting for delivery", tone: "amber" },
  cancelled: { label: "Cancelled", tone: "red" },
} as const;

/**
 * Shipping as staff see it: not shipped → shipped → delivered. The warehouse's own steps (picking,
 * packed) count as not shipped; loaded on a van or out with a driver is shipped. `delivery` is the
 * delivery order's status (or the customer-facing stage, which says the same for these).
 */
export type ShipStage = "to_ship" | "shipped" | "delivered" | "failed";

export const SHIPPING: Record<ShipStage, { label: string; tone: "slate" | "amber" | "green" | "red" }> = {
  to_ship: { label: "Not shipped", tone: "slate" },
  shipped: { label: "Shipped", tone: "amber" },
  delivered: { label: "Delivered", tone: "green" },
  failed: { label: "Delivery failed", tone: "red" },
};

export function shipStage(fulfilment: string, delivery: string | null | undefined): ShipStage {
  if (delivery === "delivered") return "delivered";
  if (delivery === "failed") return "failed";
  if (fulfilment === "loaded" || delivery === "dispatched" || delivery === "out_for_delivery") return "shipped";
  return "to_ship";
}

/** How much of an invoice's goods have reached the customer (lib/delivery-state.ts). */
export type DeliveryState = "delivered" | "partly" | "not_delivered";
export const DELIVERY_STATE = {
  delivered: { label: "Delivered in full", tone: "green" },
  partly: { label: "Partly delivered", tone: "amber" },
  not_delivered: { label: "Nothing delivered yet", tone: "slate" },
} as const;

export const FULFILMENT = {
  new: { label: "To pick", tone: "slate" },
  picking: { label: "Picking", tone: "amber" },
  packed: { label: "Packed", tone: "violet" },
  loaded: { label: "Loaded", tone: "green" },
} as const;
