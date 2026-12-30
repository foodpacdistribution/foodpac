import { describe, expect, it } from "vitest";
import { CUTS, isSeaweed, productFor, piecesPerSheet, pieceSize, sheetsIn, sheetsPerWeek, packsFor } from "./cuts";

const cut = (id: string) => CUTS.find((c) => c.id === id)!;

describe("nori cuts", () => {
  it("sizes each piece from the 19 × 21 cm sheet", () => {
    expect(CUTS.map(pieceSize)).toEqual([[19, 21], [16.5, 19], [10.5, 19], [7, 19], [3.5, 19], [5.3, 9.5]]);
  });

  it("rounds a week's sheets up to whole ones", () => {
    expect(sheetsPerWeek(cut("half"), 60, 6)).toBe(360); // 10.5 cut sheets, one each
    expect(sheetsPerWeek(cut("gunkan"), 10, 5)).toBe(9);
    expect(sheetsPerWeek(cut("full"), 0, 7)).toBe(0);
  });
});

describe("sheets in a pack", () => {
  const nori = { name: "10.5 cut nori 10.5 切海苔", packSize: "100 packets / carton", unit: "packet" };
  it("is 50 a packet and 5000 a carton for our nori", () => {
    expect(sheetsIn(nori)).toEqual({ pack: 50, carton: 5000 });
    expect(sheetsIn({ ...nori, name: "Full size nori 海苔" })).toEqual({ pack: 50, carton: 5000 });
  });
  it("says nothing for other products", () => {
    expect(sheetsIn({ ...nori, name: "AZUMA FOOD seaweed salad 1kg*12pk/ctn" })).toBeNull();
    expect(sheetsIn({ ...nori, name: "Shredded nori 1kg" })).toBeNull();
    expect(sheetsIn({ ...nori, unit: "carton" })).toBeNull();
  });
  it("rounds up to whole packets", () => {
    expect([0, 1, 50, 51, 360].map(packsFor)).toEqual([0, 1, 1, 2, 8]);
  });
});

describe("productFor", () => {
  const shelf = [
    { name: "10.5 cut nori 10.5 切海苔", stock: 3 },
    { name: "16.5 cut nori 16.5 切海苔", stock: 3 },
    { name: "Full size nori 海苔", stock: 3 },
    { name: "AZUMA FOOD seaweed salad 1kg, full tray", stock: 9 },
  ];
  it("finds the size each cut starts from", () => {
    expect(productFor("full", shelf)?.name).toBe("Full size nori 海苔");
    expect(productFor("16.5", shelf)?.name).toMatch(/^16\.5/);
    expect(productFor("10.5", shelf)?.name).toMatch(/^10\.5/);
    expect(productFor("full", shelf.slice(3))).toBeUndefined();
  });
  it("doesn't count the strip left over from the 16.5 cm cut", () => {
    expect(piecesPerSheet(cut("medium"))).toBe(1);
  });
});

describe("isSeaweed", () => {
  it("knows nori by name or category, in English and Chinese", () => {
    const p = (name: string, category = "Pantry") => isSeaweed({ name, category });
    expect(p("Sushi NORI full sheet 100pc")).toBe(true);
    expect(p("寿司海苔 50片")).toBe(true);
    expect(p("Gold 100pc", "Seaweed")).toBe(true);
    expect(p("Noritake plate")).toBe(false);
    expect(p("Sushi tray")).toBe(false);
  });
});
