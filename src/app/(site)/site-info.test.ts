import { describe, expect, it } from "vitest";
import { postalAddress } from "./site-info";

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
