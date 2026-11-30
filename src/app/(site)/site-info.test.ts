import { describe, expect, it } from "vitest";
import { postalAddress, SITE, siteInfo } from "./site-info";

describe("postalAddress", () => {
  it("splits an Australian address into street, suburb, state and postcode", () => {
    expect(postalAddress("81 Pentex St, Salisbury QLD 4107")).toEqual({
      "@type": "PostalAddress",
      streetAddress: "81 Pentex St",
      addressLocality: "Salisbury",
      addressRegion: "QLD",
      postalCode: "4107",
      addressCountry: "AU",
    });
    expect(postalAddress("Unit 3, 12 Smith Rd, Acacia Ridge qld 4110, Australia")).toMatchObject({
      streetAddress: "Unit 3, 12 Smith Rd",
      addressLocality: "Acacia Ridge",
      addressRegion: "QLD",
      postalCode: "4110",
    });
  });

  it("keeps an address it can't split as one line", () => {
    expect(postalAddress("Salisbury depot")).toEqual({ "@type": "PostalAddress", streetAddress: "Salisbury depot", addressRegion: "QLD", addressCountry: "AU" });
  });
});

describe("the ABN", () => {
  const settings = { contactPhone: "", contactEmail: "", contactAddress: "", openingHours: "" };

  it("is a real one (its check digits add up)", () => {
    const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const digits = [...SITE.abn.replace(/\s/g, "")].map(Number);
    expect(digits).toHaveLength(11);
    digits[0] -= 1;
    expect(digits.reduce((t, d, i) => t + d * weights[i], 0) % 89).toBe(0);
  });

  it("is the built-in one unless Settings has another", () => {
    expect(siteInfo({ ...settings, abn: " " }).abn).toBe("76 691 771 730");
    expect(siteInfo({ ...settings, abn: "11 222 333 444" }).abn).toBe("11 222 333 444");
  });
});
