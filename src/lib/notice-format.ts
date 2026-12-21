// How a notice from the office is laid out: its first line is the title, the rest the body.
// Lines that start with a day ("Fri 25 Dec – CLOSED", "12月25日（周五）休息") become a small
// timetable, with closed days picked out.

export type NoticeDay = { when: string; what: string; closed: boolean };
export type NoticeBlock = { kind: "text"; lines: string[] } | { kind: "days"; days: NoticeDay[] };
export type NoticeLayout = { title: string; blocks: NoticeBlock[]; closedDays: string[]; chinese: boolean };

const MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const DAY = "mon|tue|wed|thu|fri|sat|sun";
const DATE = new RegExp(
  [`\\d{1,2}\\s*(?:${MONTH})`, `(?:${MONTH})[a-z]*\\.?\\s*\\d{1,2}`, `\\d{1,2}月\\d{1,2}日`, `\\b\\d{1,2}/\\d{1,2}\\b`, `\\b(?:${DAY})[a-z]*\\b`, `(?:周|星期)[一二三四五六日天]`].join("|"),
  "i",
);
/** "When – what", or "when（周五）what" in Chinese. */
const SPLIT = /^(.+?)(?:\s+[–—-]\s+|\s*[:：]\s+|(?<=[）)])\s*)(\S.*)$/;
const CLOSED = /\bclosed\b|\bno deliver|休息|放假|停业|不营业|不送货/i;
const CJK = /[\u3400-\u9fff]/;

function asDay(line: string): NoticeDay | null {
  const m = SPLIT.exec(line.trim());
  if (!m || !DATE.test(m[1]) || m[1].length > 30) return null;
  return { when: m[1].trim(), what: m[2].trim(), closed: CLOSED.test(m[2]) };
}

export function layoutNotice(message: string): NoticeLayout {
  const lines = message.replace(/\r\n?/g, "\n").trim().split("\n");
  const title = lines.shift()!.trim();
  const blocks: NoticeBlock[] = [];
  let text: string[] = [];
  const flush = () => {
    // Blank lines at either end of a paragraph group are just spacing.
    while (text.length && !text[0].trim()) text.shift();
    while (text.length && !text.at(-1)!.trim()) text.pop();
    if (text.length) blocks.push({ kind: "text", lines: text });
    text = [];
  };
  for (const line of lines) {
    const day = asDay(line);
    if (!day) {
      text.push(line.trim());
      continue;
    }
    flush();
    const last = blocks.at(-1);
    if (last?.kind === "days") last.days.push(day);
    else blocks.push({ kind: "days", days: [day] });
  }
  flush();
  const closedDays = blocks.flatMap((b) => (b.kind === "days" ? b.days.filter((d) => d.closed).map((d) => d.when) : []));
  return { title, blocks, closedDays, chinese: CJK.test(message) };
}
