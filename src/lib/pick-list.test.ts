import { describe, expect, it } from "vitest";
import { pickRows } from "./pick-list";

const line = { sku: "A", name: "Bowl", productId: "p", unit: "packet", qty: 8, unitPriceCents: 500, perCarton: null, cartonPriceCents: null, backorderQty: 0 };
const byCarton = { ...line, perCarton: 8, cartonPriceCents: 4000 };
const short = (items: Parameters<typeof pickRows>[0]) => pickRows(items).map((r) => [r.sku, r.qty, r.unit, r.waiting]);

describe("pickRows", () => {
  it("counts goods the way they were bought", () => {
    expect(short([byCarton])).toEqual([["A", 1, "carton", 0]]);
    // A carton's worth bought as packs stays packs.
    expect(short([line])).toEqual([["A", 8, "packet", 0]]);
    expect(short([{ ...line, unit: "carton", qty: 3 }])).toEqual([["A", 3, "carton", 0]]);
  });
  it("adds up orders, with a row for each way a product was bought", () => {
    expect(short([line, { ...byCarton, qty: 16 }, { ...line, qty: 2 }, byCarton, { ...line, sku: "0" }])).toEqual([
      ["0", 8, "packet", 0],
      ["A", 3, "carton", 0],
      ["A", 10, "packet", 0],
    ]);
  });
  it("leaves out what's waiting for stock", () => {
    expect(short([{ ...line, backorderQty: 3 }])).toEqual([["A", 5, "packet", 3]]);
    expect(short([{ ...byCarton, qty: 16, backorderQty: 8 }])).toEqual([["A", 1, "carton", 1]]);
    expect(short([{ ...byCarton, qty: 16, backorderQty: 16 }])).toEqual([["A", 0, "carton", 2]]);
    // Part of a carton is there: counted in packs, so the units still add up.
    expect(short([{ ...byCarton, qty: 16, backorderQty: 6 }])).toEqual([
      ["A", 1, "carton", 0],
      ["A", 2, "packet", 6],
    ]);
  });
});
