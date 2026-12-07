import { describe, expect, it } from "vitest";
import { categoryHref, categorySlug, linksToStock, stockedCategories } from "./content";

describe("category addresses", () => {
  it("reads well and keeps the meaning of &", () => {
    expect(categorySlug("Cups & lids")).toBe("cups-and-lids");
    expect(categoryHref("Pantry & dry goods")).toBe("/categories/pantry-and-dry-goods");
    expect(categorySlug("  Gloves (nitrile) / vinyl ")).toBe("gloves-nitrile-vinyl");
  });

});

describe("stockedCategories", () => {
  const c = (name: string, n: number, showInMenu = true) => ({ name, n, text: "", showInMenu });
  it("offers the menu's categories with something on sale, in their order", () => {
    const counts = [c("Frozen food", 3), c("Cups & lids", 0), c("Seasonal", 2, false), c("Bags & wraps", 1)];
    expect(stockedCategories(counts).map((x) => x.title)).toEqual(["Frozen food", "Bags & wraps"]);
  });
  it("offers all of the menu's categories while nothing is on sale", () => {
    expect(stockedCategories([c("A", 0), c("B", 0, false), c("C", 0)]).map((x) => x.title)).toEqual(["A", "C"]);
  });
});

describe("linksToStock", () => {
  const counts = [
    { name: "Takeaway containers", n: 1 },
    { name: "Cups & lids", n: 0 },
  ];
  it("keeps links to categories with products and to other pages", () => {
    expect(linksToStock("/categories/takeaway-containers", counts)).toBe(true);
    expect(linksToStock("/products", counts)).toBe(true);
    expect(linksToStock("/register", counts)).toBe(true);
  });
  it("drops links to empty or unknown categories", () => {
    expect(linksToStock("/categories/cups-and-lids", counts)).toBe(false);
    expect(linksToStock("/categories/bags-and-wraps", counts)).toBe(false);
  });
});
