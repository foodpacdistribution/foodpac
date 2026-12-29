import { describe, expect, it } from "vitest";
import { invoiceFigures } from "./invoice-figures";

const order = { subtotalCents: 3000, discountCents: 0, promoCode: null, deliveryFeeCents: 0, gstCents: 100, totalCents: 3100, creditAppliedCents: 0, paidCents: 0, paymentStatus: "unpaid" as const, status: "confirmed" as const };
const item = (gst: boolean, lineCents: number) => ({ gst, lineCents, qty: 1, unit: "packet", unitPriceCents: lineCents, perCarton: null, cartonPriceCents: null }) as Parameters<typeof invoiceFigures>[1][number];
const labels = (f: ReturnType<typeof invoiceFigures>) => Object.fromEntries(f.totals.map((t) => [t.label, t.cents]));

describe("invoice totals", () => {
  it("shows what part of the order is GST free", () => {
    expect(labels(invoiceFigures(order, [item(true, 1000), item(false, 2000)]))).toEqual({ "Sub Total": 3000, "(includes GST free)": 2000, "GST (10%)": 100, "Invoice Amount": 3100, "Amount Due": 3100 });
  });
  it("leaves out rows that are zero, and takes off store credit", () => {
    expect(labels(invoiceFigures({ ...order, creditAppliedCents: 600 }, [item(true, 1000)]))).toEqual({ "Sub Total": 3000, "GST (10%)": 100, "Invoice Amount": 3100, "Paid with store credit": -600, "Amount Due": 2500 });
  });
  it("shows a promotion code between the goods and GST", () => {
    const f = invoiceFigures({ ...order, discountCents: 300, promoCode: "TEN", gstCents: 270, totalCents: 2970 }, [item(true, 3000)]);
    expect(f.totals.map((t) => [t.label, t.cents])).toEqual([["Sub Total", 3000], ["Promo code TEN", -300], ["GST (10%)", 270], ["Invoice Amount", 2970], ["Amount Due", 2970]]);
  });
  it("takes off payments received", () => {
    expect(labels(invoiceFigures({ ...order, creditAppliedCents: 600, paidCents: 1000 }, []))).toMatchObject({ "Payments received": -1000, "Amount Due": 1500 });
  });
  it("has nothing due once paid or cancelled", () => {
    expect(invoiceFigures({ ...order, paymentStatus: "paid" }, []).dueCents).toBe(0);
    expect(labels(invoiceFigures({ ...order, status: "cancelled" }, []))).not.toHaveProperty("Amount Due");
  });
});
