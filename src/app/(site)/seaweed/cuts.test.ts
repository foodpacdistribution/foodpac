import { describe, expect, it } from "vitest";
import { CUTS, isSeaweed, pieceSize, sheetsPerWeek } from "./cuts";

const cut = (id: string) => CUTS.find((c) => c.id === id)!;

describe("nori cuts", () => {
  it("sizes each piece from the 19 × 21 cm sheet", () => {
    expect(CUTS.map(pieceSize)).toEqual([[19, 21], [10.5, 19], [7, 19], [3.5, 19], [5.3, 9.5]]);
  });

  it("rounds a week's sheets up to whole ones", () => {
    expect(sheetsPerWeek(cut("half"), 60, 6)).toBe(180);
    expect(sheetsPerWeek(cut("gunkan"), 10, 5)).toBe(9);
    expect(sheetsPerWeek(cut("full"), 0, 7)).toBe(0);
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
