// The standard nori sheet (19 × 21 cm) and the ways kitchens cut it.

import { cartonSize } from "@/lib/stock-units";

export const SHEET = { width: 19, height: 21 };

/** `rows` are the cuts down the 21 cm side, in cm; `offcut` means the last one is left over. */
export type Cut = { id: string; label: string; cols: number; rows: number[]; offcut?: boolean; text: string; buy: "full" | "16.5" | "10.5" };

const even = (n: number) => Array.from({ length: n }, () => SHEET.height / n);

export const CUTS: Cut[] = [
  { id: "full", label: "Large rolls", cols: 1, rows: even(1), text: "Futomaki and sushi sandwiches take the whole sheet.", buy: "full" },
  { id: "medium", label: "Medium rolls", cols: 1, rows: [16.5, 4.5], offcut: true, text: "Enough to close a medium roll with less overlap than a whole sheet.", buy: "16.5" },
  { id: "half", label: "Small rolls and hand rolls", cols: 1, rows: even(2), text: "Hosomaki, inside-out rolls and hand rolls take half a sheet.", buy: "10.5" },
  { id: "third", label: "Onigiri", cols: 1, rows: even(3), text: "A third of a sheet wraps one rice ball.", buy: "full" },
  { id: "gunkan", label: "Gunkan", cols: 1, rows: even(6), text: "A narrow strip stands up around the rice and holds the topping.", buy: "full" },
  { id: "eighth", label: "Ramen and rice bowls", cols: 2, rows: even(4), text: "Small rectangles to tuck in at the side of the bowl.", buy: "full" },
];

export const piecesPerSheet = (c: Cut) => c.cols * (c.rows.length - (c.offcut ? 1 : 0));

/** A piece's two sides in cm, shorter side first. */
export function pieceSize(c: Cut): [number, number] {
  const [a, b] = [SHEET.width / c.cols, c.rows[0]].map((n) => Math.round(n * 10) / 10);
  return a < b ? [a, b] : [b, a];
}

/** The sizes nori is sold in, as written in the products' names. */
const SIZES = { full: /full|整张/i, "16.5": /16\.5/, "10.5": /10\.5/ };

/** Whole sheets in a packet of the nori we sell, whichever size they are then cut to. */
export const SHEETS_PER_PACK = 50;

/**
 * Whole sheets in a packet, and in a carton when it's sold by that too, with the pieces in a
 * packet for the 10.5 cm cut (each sheet cut in two); null for anything but nori in
 * our three sizes sold by the packet (another nori product may be packed differently).
 */
export function sheetsIn(p: { name: string; packSize: string; unit: string }): { pack: number; carton: number | null; halves: number | null } | null {
  if (!isNori(p) || !/^(packet|pack|pkt|pk)s?$/i.test(p.unit.trim()) || !Object.values(SIZES).some((size) => size.test(p.name))) return null;
  const per = cartonSize(p.packSize, p.unit);
  return { pack: SHEETS_PER_PACK, carton: per && per * SHEETS_PER_PACK, halves: SIZES["10.5"].test(p.name) ? SHEETS_PER_PACK * 2 : null };
}

/** The product sold in the size a cut starts from, read from its name ("10.5 cut nori", "Full size nori"), in stock first. */
export function productFor<P extends { name: string; stock: number }>(buy: Cut["buy"], products: P[]) {
  const fits = products.filter((p) => isNori(p) && SIZES[buy].test(p.name));
  return fits.find((p) => p.stock > 0) ?? fits[0];
}

/** Whole sheets needed for a week of `perDay` pieces, over `days` open days. */
export const sheetsPerWeek = (c: Cut, perDay: number, days: number) => Math.ceil((perDay * days) / piecesPerSheet(c));

export const packsFor = (sheets: number) => Math.ceil(sheets / SHEETS_PER_PACK);

/** True for the shop's nori and seaweed, by its name or category in either language. */
export const isSeaweed = (p: { name: string; category: string }) => /\bnori\b|seaweed|海苔|紫菜/i.test(`${p.name} ${p.category}`);

/** Sheets of nori, not other seaweed (a seaweed salad). */
export const isNori = (p: { name: string }) => /\bnori\b|海苔/i.test(p.name);
