import { describe, expect, it } from "vitest";
import { layoutNotice } from "./notice-format";

describe("laying out a notice", () => {
  it("turns holiday hours into a timetable, closed days picked out", () => {
    const n = layoutNotice(
      "Christmas & New Year trading hours\n\nThu 24 Dec – Open as usual\nFri 25 Dec – CLOSED\nMon 28 Dec – CLOSED\n\nThere are no deliveries on closed days, so please order early.\n\nMerry Christmas!",
    );
    expect(n.title).toBe("Christmas & New Year trading hours");
    expect(n.chinese).toBe(false);
    expect(n.blocks).toEqual([
      {
        kind: "days",
        days: [
          { when: "Thu 24 Dec", what: "Open as usual", closed: false },
          { when: "Fri 25 Dec", what: "CLOSED", closed: true },
          { when: "Mon 28 Dec", what: "CLOSED", closed: true },
        ],
      },
      { kind: "text", lines: ["There are no deliveries on closed days, so please order early.", "", "Merry Christmas!"] },
    ]);
    expect(n.closedDays).toEqual(["Fri 25 Dec", "Mon 28 Dec"]);
  });

  it("reads Chinese dates", () => {
    const n = layoutNotice("圣诞及新年营业安排\n\n12月24日（周四）正常营业\n12月25日（周五）休息\n\n休息日不送货，请提前下单。");
    expect(n.chinese).toBe(true);
    expect(n.blocks[0]).toEqual({
      kind: "days",
      days: [
        { when: "12月24日（周四）", what: "正常营业", closed: false },
        { when: "12月25日（周五）", what: "休息", closed: true },
      ],
    });
    // Starts with 休息 but isn't a date.
    expect(n.blocks[1]).toEqual({ kind: "text", lines: ["休息日不送货，请提前下单。"] });
  });

  it("leaves ordinary lines alone", () => {
    const n = layoutNotice("New cups in stock\n2 for 1 – this week only\n10% off: all lids");
    expect(n.blocks).toEqual([{ kind: "text", lines: ["2 for 1 – this week only", "10% off: all lids"] }]);
    expect(layoutNotice("Just one line").blocks).toEqual([]);
  });
});
