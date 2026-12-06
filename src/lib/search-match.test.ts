import { describe, expect, it } from "vitest";
import { matchProducts, type SearchEntry, wordFit } from "./search-match";

const p = (sku: string, name: string, extra: Partial<SearchEntry> = {}): SearchEntry => ({
  id: sku,
  sku,
  name,
  category: "Takeaway Containers",
  packSize: "500 / ctn",
  barcode: null,
  hasImage: false,
  imageAt: "2026-01-01T00:00:00Z",
  ...extra,
});

const catalogue = [
  p("BOX-12", "Kraft noodle box 16oz"),
  p("CUP-08", "Double wall coffee cup 8oz", { category: "Cups & Lids", barcode: "9312345678901" }),
  p("CUP-12", "Double wall coffee cup 12oz", { category: "Cups & Lids" }),
  p("LID-90", "Sip lid for cups 90mm", { category: "Cups & Lids" }),
  p("CAFE-1", "Café napkins", { category: "Serviettes" }),
];

describe("matchProducts", () => {
  it("needs every word, in any order and case", () => {
    expect(matchProducts(catalogue, "12oz CUP").map((e) => e.sku)).toEqual(["CUP-12"]);
    expect(matchProducts(catalogue, "noodle pizza")).toEqual([]);
  });

  it("puts an exact SKU or barcode first, then SKU and name prefixes", () => {
    expect(matchProducts(catalogue, "cup-12")[0].sku).toBe("CUP-12");
    expect(matchProducts(catalogue, "9312345678901").map((e) => e.sku)).toEqual(["CUP-08"]);
    expect(matchProducts(catalogue, "cup").map((e) => e.sku)).toEqual(["CUP-08", "CUP-12", "LID-90"]);
  });

  it("matches pack size and category, ignores accents, and limits the list", () => {
    expect(matchProducts(catalogue, "serviettes").map((e) => e.sku)).toEqual(["CAFE-1"]);
    expect(matchProducts(catalogue, "cafe").map((e) => e.sku)).toEqual(["CAFE-1"]);
    expect(matchProducts(catalogue, "ctn", 2)).toHaveLength(2);
    expect(matchProducts(catalogue, "   ")).toEqual([]);
  });
});

describe("matchProducts on the real names that weren't found (Dec 2026)", () => {
  const shelf = [
    p("PB1050", "PAPER BOWL 1050ml (32oz) Bamboo Printed 竹纹纸碗 50pc*12sleeves/ctn"),
    p("FP650", "FORTUNE PAK rectangular food container 650ml 打包方盒 50pc*10pk/ctn"),
    p("SC1", "FORTUNE PAK sugarcane regular snack box 850ml 甘蔗渣食品盒 50pcs*4pac/ctn"),
    p("PC50", "TOP CHOICE hinged lid portion cup-clear 50ml (2oz) 带盖酱料杯 100pc*10Sle/ctn"),
    p("FOODPAC", "Foodpac carry bag"),
    p("PACK1", "Cling wrap pack 30cm"),
    p("HL1216W", "PAC plastic hot lid white - 8/12/16 oz 白色咖啡杯盖 90mm HL1216W 50pc * 20sle/ctn"),
    p("PET98", "Pet lid flat 98mm (fit 16-24oz) 冷饮杯平盖 50pc*20sle/ctn"),
    p("CUP15", "Sauce cup 1.5oz"),
  ];
  const skus = (q: string, n = 3) => matchProducts(shelf, q, n).map((e) => e.sku);

  it("puts a whole size first: 50ml is the 50ml cup, not a 1050ml bowl", () => {
    expect(skus("50ml", 1)).toEqual(["PC50"]);
    expect(skus("50 ml", 1)).toEqual(["PC50"]);
    expect(skus("5oz")).toEqual(["CUP15"]); // inside 1.5oz, so last…
    expect(skus("1.5oz", 1)).toEqual(["CUP15"]);
  });

  it("puts a whole word first: pac is the PAC lid, not pack or Foodpac", () => {
    expect(skus("pac", 1)).toEqual(["HL1216W"]);
    expect(skus("pac lid")).toEqual(["HL1216W"]);
    expect(skus("lid pac")).toEqual(["HL1216W"]);
    expect(skus("lid", 3)).toEqual(expect.arrayContaining(["HL1216W", "PET98", "PC50"]));
  });

  it("finds Chinese anywhere in the name", () => {
    expect(skus("酱料杯")).toEqual(["PC50"]);
    expect(skus("杯盖")).toEqual(["HL1216W"]);
  });
});

describe("wordFit", () => {
  it("tells whole words and numbers from parts of them", () => {
    expect(wordFit("cup (50ml) 2oz", "50ml")).toBe(0);
    expect(wordFit("bowl 1050ml", "50ml")).toBe(2);
    expect(wordFit("plastic lids", "lid")).toBe(1);
    expect(wordFit("foodpac bag", "pac")).toBe(2);
    expect(wordFit("cup 1.5oz", "5oz")).toBe(2);
    expect(wordFit("cup", "lid")).toBeNull();
  });
});
