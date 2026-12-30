// The standard nori sheet (19 × 21 cm) and the ways kitchens cut it.

export const SHEET = { width: 19, height: 21 };

export type Cut = { id: string; label: string; cols: number; rows: number; text: string };

export const CUTS: Cut[] = [
  { id: "full", label: "Large rolls", cols: 1, rows: 1, text: "Futomaki and sushi sandwiches take the whole sheet." },
  { id: "half", label: "Small rolls and hand rolls", cols: 1, rows: 2, text: "Hosomaki, inside-out rolls and hand rolls take half a sheet." },
  { id: "third", label: "Onigiri", cols: 1, rows: 3, text: "A third of a sheet wraps one rice ball." },
  { id: "gunkan", label: "Gunkan", cols: 1, rows: 6, text: "A narrow strip stands up around the rice and holds the topping." },
  { id: "eighth", label: "Ramen and rice bowls", cols: 2, rows: 4, text: "Small rectangles to tuck in at the side of the bowl." },
];

export const piecesPerSheet = (c: Cut) => c.cols * c.rows;

/** A piece's two sides in cm, shorter side first. */
export function pieceSize(c: Cut): [number, number] {
  const [a, b] = [SHEET.width / c.cols, SHEET.height / c.rows].map((n) => Math.round(n * 10) / 10);
  return a < b ? [a, b] : [b, a];
}

/** Whole sheets needed for a week of `perDay` pieces, over `days` open days. */
export const sheetsPerWeek = (c: Cut, perDay: number, days: number) => Math.ceil((perDay * days) / piecesPerSheet(c));

/** True for the shop's nori and seaweed, by its name or category in either language. */
export const isSeaweed = (p: { name: string; category: string }) => /\bnori\b|seaweed|海苔|紫菜/i.test(`${p.name} ${p.category}`);
