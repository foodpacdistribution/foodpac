// How long what a customer owes has been overdue, for their statement of account.

export const AGES = [
  { key: "current", label: "Not due yet" },
  { key: "d30", label: "1–30 days overdue" },
  { key: "d60", label: "31–60 days overdue" },
  { key: "older", label: "Over 60 days" },
] as const;

export type Ages = Record<(typeof AGES)[number]["key"], number>;

/** Whole days from one 'YYYY-MM-DD' day to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** What's owing, split by how many days past due it is. Due today, or with no due date, isn't overdue. */
export function ageing(invoices: { dueDate: string | null; totalCents: number }[], today: string): Ages {
  const ages: Ages = { current: 0, d30: 0, d60: 0, older: 0 };
  for (const i of invoices) {
    const late = i.dueDate ? daysBetween(i.dueDate, today) : 0;
    ages[late <= 0 ? "current" : late <= 30 ? "d30" : late <= 60 ? "d60" : "older"] += i.totalCents;
  }
  return ages;
}
