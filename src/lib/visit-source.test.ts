import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanSource, referrerSource, taggedSource } from "./visit-source";

describe("where a visitor came from", () => {
  it("reads the ad's own tags first", () => {
    expect(taggedSource("?utm_source=google&utm_medium=cpc&utm_campaign=spring-cafes&gclid=x")).toBe("google / cpc / spring-cafes");
    expect(taggedSource("?utm_source=flyer")).toBe("flyer");
  });
  it("knows the ad networks' click ids when there are no tags", () => {
    expect(taggedSource("?gclid=abc")).toBe("google / cpc");
    expect(taggedSource("?utm_source=&fbclid=abc")).toBe("facebook");
    expect(taggedSource("?category=Cups")).toBeNull();
  });
  it("names the search engine or site, but never our own pages", () => {
    const own = "www.foodpacdistribution.com.au";
    expect(referrerSource("https://www.google.com.au/", own)).toBe("google / search");
    expect(referrerSource("https://cn.bing.com/search?q=x", own)).toBe("bing / search");
    expect(referrerSource("https://www.localguide.com.au/a?b=c", own)).toBe("localguide.com.au");
    expect(referrerSource("https://notgoogle.example/", own)).toBe("notgoogle.example");
    expect(referrerSource("https://foodpacdistribution.com.au/products", own)).toBeNull();
    expect(referrerSource("https://checkout.stripe.com/c/pay", own)).toBeNull();
    expect(referrerSource("", own)).toBeNull();
  });
  it("keeps it to one short line", () => {
    expect(cleanSource("  a\n\tb\u0000 ")).toBe("a b");
    expect(cleanSource("x".repeat(500))).toHaveLength(120);
    expect(cleanSource(" ")).toBeNull();
  });
});

describe("remembering it", () => {
  const kept = new Map<string, string>();
  const visit = async (search: string, referrer = "") => {
    vi.resetModules();
    vi.stubGlobal("window", { location: { search, hostname: "www.shop.test" } });
    vi.stubGlobal("document", { referrer });
    return (await import("./visit-source")).visitSource();
  };
  beforeEach(() => {
    kept.clear();
    vi.useFakeTimers({ now: new Date("2026-12-20T00:00:00Z") });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("still knows the ad when they come back later by search, for 30 days", async () => {
    expect(await visit("?gclid=1")).toBe("google / cpc");
    vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
    expect(await visit("", "https://www.google.com/")).toBe("google / cpc");
    vi.setSystemTime(new Date("2027-01-25T00:00:00Z"));
    expect(await visit("", "https://www.google.com/")).toBe("google / search");
  });
  it("goes by the latest ad", async () => {
    await visit("", "https://www.google.com/");
    expect(await visit("?utm_source=facebook&utm_medium=paid")).toBe("facebook / paid");
  });
  it("works without storage", async () => {
    vi.stubGlobal("localStorage", undefined);
    expect(await visit("?gclid=1")).toBe("google / cpc");
    expect(await visit("")).toBe("");
  });
});
