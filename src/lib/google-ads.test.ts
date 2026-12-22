import { describe, expect, it } from "vitest";
import { adsConfig, parseAdsId, parseAdsLabel } from "./google-ads";

describe("Google Ads settings", () => {
  it("takes the conversion ID however it's pasted", () => {
    expect(parseAdsId("AW-123456789")).toBe("AW-123456789");
    expect(parseAdsId(" aw-123456789 ")).toBe("AW-123456789");
    expect(parseAdsId("123456789")).toBe("AW-123456789");
    expect(parseAdsId("'send_to': 'AW-123456789/AbC-D_efG'")).toBe("AW-123456789");
    expect(parseAdsId("")).toBe("");
    expect(parseAdsId("G-ABC123")).toBeNull();
  });

  it("takes a label alone or from a whole send_to value", () => {
    expect(parseAdsLabel("AbC-D_efG")).toBe("AbC-D_efG");
    expect(parseAdsLabel("AW-123456789/AbC-D_efG")).toBe("AbC-D_efG");
    expect(parseAdsLabel("'AW-123456789/AbC-D_efG'")).toBe("AbC-D_efG");
    expect(parseAdsLabel("")).toBe("");
    expect(parseAdsLabel("<script>")).toBeNull();
  });

  it("is off without an ID, and sends each conversion to its own label", () => {
    expect(adsConfig({ googleAdsId: "", googleAdsLabels: { signup: "abcd" } })).toBeNull();
    expect(adsConfig({ googleAdsId: "AW-123456789", googleAdsLabels: { signup: "Sign_up1", order: "Ord-er22" } })).toEqual({
      id: "AW-123456789",
      sendTo: { signup: "AW-123456789/Sign_up1", order: "AW-123456789/Ord-er22" },
    });
  });
});
