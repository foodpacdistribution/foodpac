// Search-as-you-type over the catalogue in the browser. Client-safe.

export type SearchEntry = {
  id: string;
  sku: string;
  name: string;
  category: string;
  packSize: string;
  barcode: string | null;
  hasImage: boolean;
  imageAt: string;
};

/** What the search reads from a product: any list of products with these fields can be searched. */
export type Searchable = { sku: string; name: string; packSize?: string; category?: string; barcode?: string | null; description?: string };

/**
 * Lower case, no accents, and a size written with a space joined up ("50 ml" → "50ml", "2 oz" →
 * "2oz"), so either way of typing it finds either way of writing it.
 */
export const normSearch = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/(\d)\s+(ml|l|ltr|lt|oz|mm|cm|g|kg|pcs|pc|pk|pkt|ctn)\b/g, "$1$2");

type Kind = "letter" | "digit" | "other";
const kind = (c: string | undefined): Kind => (!c ? "other" : /[a-z]/.test(c) ? "letter" : /\d/.test(c) ? "digit" : "other");

/**
 * How well `word` appears in `hay`: 0 = a whole word or number ("pac" in "pac lid", "50ml" in
 * "(50ml)"), 1 = the start of one ("lid" in "lids"), 2 = inside one ("pac" in "foodpac", "50ml"
 * in "1050ml"), null = not there. Chinese and other text without spaces counts wherever it is.
 */
export function wordFit(hay: string, word: string): 0 | 1 | 2 | null {
  const first = kind(word[0]);
  const last = kind(word[word.length - 1]);
  let best: 0 | 1 | 2 | null = null;
  for (let i = hay.indexOf(word); i !== -1; i = hay.indexOf(word, i + 1)) {
    const prev = hay[i - 1];
    // "5oz" inside "1.5oz" is part of a bigger number.
    const inNumber = first === "digit" && prev === "." && kind(hay[i - 2]) === "digit";
    const starts = first === "other" || (kind(prev) !== first && !inNumber);
    const ends = last === "other" || kind(hay[i + word.length]) !== last;
    const fit = starts && ends ? 0 : starts ? 1 : 2;
    if (best === null || fit < best) best = fit;
    if (best === 0) break;
  }
  return best;
}

/**
 * Best `limit` products for `query`: every word must appear in the SKU, barcode, name, pack size,
 * category or description, in any order. Exact SKU/barcode first, then the closest fits (whole
 * words and sizes before parts of them: "50ml" before "1050ml", "pac" before "pack"), SKUs then
 * names starting with it first among equals, then catalogue order.
 */
export function matchProducts<T extends Searchable>(entries: T[], query: string, limit = 6): T[] {
  const q = normSearch(query.trim());
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { e: T; rank: number; fit: number; i: number }[] = [];
  entries.forEach((e, i) => {
    const sku = normSearch(e.sku);
    const barcode = normSearch(e.barcode ?? "");
    const name = normSearch(e.name);
    const hay = `${sku} ${barcode} ${name} ${normSearch(e.packSize ?? "")} ${normSearch(e.category ?? "")} ${normSearch(e.description ?? "")}`;
    let fit = 0;
    for (const w of words) {
      const f = wordFit(hay, w);
      if (f === null) return;
      fit += f;
    }
    const rank = sku === q || (barcode && barcode === q) ? 0 : 1;
    // Closer fits first; among equal ones, a SKU then a name starting with what was typed.
    scored.push({ e, rank, fit: fit * 4 + (sku.startsWith(q) ? 0 : 2) + (name.startsWith(q) ? 0 : 1), i });
  });
  return scored
    .sort((a, b) => a.rank - b.rank || a.fit - b.fit || a.i - b.i)
    .slice(0, limit)
    .map((s) => s.e);
}
