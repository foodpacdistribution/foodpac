import { describe, expect, it } from "vitest";
import { nextCheckMs } from "./live-pace";

const min = 60_000;

describe("how often a live screen checks", () => {
  it("is quick while someone is using it", () => {
    expect(nextCheckMs("admin", 0)).toBe(30_000);
    expect(nextCheckMs("tracking", 0)).toBe(20_000);
  });
  it("slows down when it's left alone", () => {
    expect(nextCheckMs("admin", 3 * min)).toBe(min);
    expect(nextCheckMs("customer", 59 * min)).toBe(min);
    expect(nextCheckMs("customer", 60 * min)).toBe(5 * min);
  });
  it("never goes quiet for drivers or the live map", () => {
    expect(nextCheckMs("driver", 600 * min)).toBe(30_000);
    expect(nextCheckMs("tracking", 600 * min)).toBe(min);
  });
});
