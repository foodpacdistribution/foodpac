// The nori page's sizes, read from the products' own names ("10.5 cut nori 10.5 切海苔", "Full size nori 海苔").

/** How long a whole sheet is, in cm, as on the product's photo. */
export const FULL_SHEET_CM = 20;

/** Sheets in a packet, whichever the size. */
export const SHEETS_PER_PACKET = 50;

/** Sheets of nori, and not something that only mentions it (or seaweed salad). */
export const isNori = (name: string) => /\bnori\b|海苔/i.test(name);

/** How long its sheets are, in cm; null when the name doesn't say. */
export function sheetCm(name: string): number | null {
  const cut = /(\d+(?:\.\d+)?)\s*(?:cm\s*)?(?:cut\b|切)/i.exec(name);
  const cm = cut ? Number(cut[1]) : /\bfull\b|全张|整张/i.test(name) ? FULL_SHEET_CM : null;
  // A count ("100 cut nori") isn't a length.
  return cm && cm <= FULL_SHEET_CM + 2 ? cm : null;
}

/** What a sheet that long is for. */
export function sheetUse(cm: number) {
  if (cm >= 19) return "The whole sheet, for thick rolls and kimbap, or to cut yourself.";
  if (cm > 12) return "Shorter than a full sheet, for medium rolls with less overlap.";
  return "About half a sheet, for thin rolls and hand rolls.";
}
