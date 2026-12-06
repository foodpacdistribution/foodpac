import { describe, expect, it } from "vitest";
import { invoiceNo, orderNoSearch } from "./doc-numbers";

describe("order and invoice numbers", () => {
  it("shares one number: SO- for the order, INV- for its invoice", () => {
    expect(invoiceNo("SO-10034")).toBe("INV-10034");
    // Not an order number of ours: left as it is.
    expect(invoiceNo("ERP-77")).toBe("ERP-77");
  });

  it("finds the order from either number, or the old FP- one", () => {
    for (const q of ["INV-10034", "inv10034", "SO-10034", "FP-10034", " fp-10034 "]) expect(orderNoSearch(q)).toBe("SO-10034");
    expect(orderNoSearch("10034")).toBe("10034");
    expect(orderNoSearch("Invicta Cafe")).toBe("Invicta Cafe");
  });
});
