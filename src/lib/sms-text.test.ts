import { describe, expect, it } from "vitest";
import { auMobile, composeSms, replyKind, showMobile, smsSegments } from "./sms-text";

describe("auMobile", () => {
  it("reads mobiles however they're written, and skips landlines", () => {
    for (const s of ["0412345678", "0412 345 678", "+61 412 345 678", "61412345678", "+61 (0)412 345 678", "0412-345-678", "07 3341 0520 / 0412 345 678"]) expect(auMobile(s), s).toBe("+61412345678");
    for (const s of ["+61 7 3341 0520", "07 3341 0520", "1300 041 234", "04123456", "04123456789", "", null]) expect(auMobile(s), String(s)).toBeNull();
    expect(showMobile("+61412345678")).toBe("0412 345 678");
  });
});

describe("smsSegments", () => {
  it("counts parts in the network's alphabet and outside it", () => {
    expect(smsSegments("a".repeat(160))).toMatchObject({ parts: 1, unicode: false });
    expect(smsSegments("a".repeat(161)).parts).toBe(2);
    expect(smsSegments("a".repeat(307)).parts).toBe(3);
    expect(smsSegments("€".repeat(80)).chars).toBe(160);
    expect(smsSegments("好".repeat(70))).toMatchObject({ parts: 1, unicode: true });
    expect(smsSegments("好".repeat(71)).parts).toBe(2);
    expect(smsSegments("")).toMatchObject({ parts: 0 });
  });
});

describe("composeSms", () => {
  const base = { name: "Noodle Boss", code: "C1001", optOut: { kind: "reply" } as const };
  it("always says who it's from and how to stop", () => {
    expect(composeSms({ ...base, body: "Hi {name} ({code}), 10% off", link: "https://x.test/order" })).toBe("Foodpac: Hi Noodle Boss (C1001), 10% off\nhttps://x.test/order\nReply STOP to opt out");
    expect(composeSms({ ...base, body: "{name}您好" })).toBe("Foodpac: Noodle Boss您好\n回复STOP退订");
    expect(composeSms({ ...base, body: "Foodpac sale" })).toBe("Foodpac sale\nReply STOP to opt out");
    expect(composeSms({ ...base, body: "Sale", optOut: { kind: "link", url: "https://x.test/s/abc" } })).toBe("Foodpac: Sale\nOpt out https://x.test/s/abc");
  });
  it("keeps curly quotes from making it cost more, and a name with no Foodpac in it from hiding the sender", () => {
    expect(smsSegments(composeSms({ ...base, body: "It’s “on” – now…" })).unicode).toBe(false);
    expect(composeSms({ ...base, name: "Foodpac Fans", body: "Hi {name}" })).toMatch(/^Foodpac: /);
  });
});

it("reads replies", () => {
  for (const s of ["STOP", " stop. ", "Stop texting me", "UNSUBSCRIBE", "退订", "Opt-out"]) expect(replyKind(s), s).toBe("stop");
  expect(replyKind("Start")).toBe("start");
  for (const s of ["2 cartons of cups please", "stopwatch", "Yes"]) expect(replyKind(s), s).toBe("other");
});
