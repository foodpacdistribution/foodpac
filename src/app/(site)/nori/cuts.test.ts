import { describe, expect, it } from "vitest";
import { isNori, sheetCm, sheetUse } from "./cuts";

describe("nori products", () => {
  it("are told by their name, in either language", () => {
    expect(isNori("10.5 cut nori 10.5 切海苔")).toBe(true);
    expect(isNori("海苔 全张")).toBe(true);
    expect(isNori("AZUMA FOOD seaweed salad 1kg*12pk/ctn")).toBe(false);
    expect(isNori("Norican gloves")).toBe(false);
  });
  it("say how long their sheets are", () => {
    expect(sheetCm("10.5 cut nori 10.5 切海苔")).toBe(10.5);
    expect(sheetCm("16.5 cut nori 16.5 切海苔")).toBe(16.5);
    expect(sheetCm("Full size nori 海苔")).toBe(20);
    expect(sheetCm("Seasoned nori snack 海苔")).toBeNull();
    expect(sheetCm("100 cut nori")).toBeNull();
  });
  it("have a use for each length", () => {
    expect(new Set([20, 16.5, 10.5].map(sheetUse)).size).toBe(3);
  });
});
