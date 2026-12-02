import { ZH } from "./i18n/zh";

// Product categories. The shop's standard ranges are stored by their English name (the website's
// menu, links and the language switch all work from it), so a range typed in Chinese or in other
// capitals is saved as the standard name: otherwise it shows twice in the menu, once of them empty.

/** The standard ranges, as in the website's menu (app/(site)/content.ts CATEGORIES). */
export const STANDARD_CATEGORIES = [
  "Takeaway containers",
  "Cups & lids",
  "Bags & wraps",
  "Cutlery & napkins",
  "Cleaning & hygiene",
  "Pantry & dry goods",
  "Frozen food",
] as const;

const squash = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const BY_NAME = new Map<string, string>(STANDARD_CATEGORIES.flatMap((c) => [[squash(c), c], ...(ZH[c] ? [[squash(ZH[c]), c] as [string, string]] : [])]));

/** "外卖餐盒" or "takeaway  Containers" → "Takeaway containers"; any other category as typed (trimmed). */
export function canonicalCategory(raw: string) {
  const t = raw.trim().replace(/\s+/g, " ");
  return BY_NAME.get(squash(t)) ?? t;
}
