import { describe, expect, it } from "vitest";
import { cleanAbn } from "./abn";

describe("cleanAbn", () => {
  it("takes a real ABN however it's typed", () => {
    for (const s of ["76691771730", "76 691 771 730", " 76-691-771-730 ", "ABN 76 691 771 730", "abn: 76691771730"]) expect(cleanAbn(s)).toBe("76 691 771 730");
    expect(cleanAbn("51 824 753 556")).toBe("51 824 753 556");
  });
  it("refuses a mistyped, made-up or missing one", () => {
    for (const s of ["76 691 771 731", "67 691 771 730", "12345678901", "11111111111", "00000000000", "7669177173", "766917717300", "691 771 730", "abc", "", null, undefined]) expect(cleanAbn(s)).toBeNull();
  });
});
