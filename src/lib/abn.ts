const WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

/**
 * An Australian Business Number as it's written ("76 691 771 730"), or null when it isn't one:
 * 11 digits whose check digits add up, which catches mistyped and made-up numbers. Spaces, dashes
 * and a leading "ABN" are fine.
 */
export function cleanAbn(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/^\s*abn\b[\s:.]*/i, "").replace(/[\s-]/g, "");
  if (!/^[1-9]\d{10}$/.test(d)) return null;
  const sum = [...d].reduce((t, c, i) => t + (Number(c) - (i === 0 ? 1 : 0)) * WEIGHTS[i], 0);
  return sum % 89 === 0 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4") : null;
}
