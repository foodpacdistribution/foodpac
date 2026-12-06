// Sales order and tax invoice numbers share one sequence: order SO-10034 has invoice INV-10034.
// Orders made before the change were FP-…; they were renumbered SO-… (stock and credit history
// still say FP-…). Client-safe.

/** The tax invoice number for an order: SO-10034 → INV-10034. */
export const invoiceNo = (orderNumber: string) => orderNumber.replace(/^SO-/, "INV-");

/** What someone typed to find an order: INV-10034, SO-10034 and the old FP-10034 all mean SO-10034. */
export const orderNoSearch = (q: string) => q.trim().replace(/^(?:INV|SO|FP)-?(?=\d)/i, "SO-");
