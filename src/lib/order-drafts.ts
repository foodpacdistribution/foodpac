import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "./db";
import { customers, orderDrafts, type OrderDraftData, users } from "./db/schema";

// Staff orders saved as drafts, to finish later (one per customer).

const text = (max: number) => z.string().max(max);

/** A draft as the order form sends it; anything else is refused. */
export const orderDraftSchema: z.ZodType<OrderDraftData> = z.object({
  lines: z
    .array(z.object({ productId: z.uuid(), qty: text(10), price: text(20), priceTouched: z.boolean(), by: z.enum(["unit", "carton"]) }))
    .max(500),
  delivery: z.object({
    deliveryDate: text(10),
    recipient: text(200),
    phone: text(50),
    address: text(500),
    instructions: text(500),
    windowStart: text(5),
    windowEnd: text(5),
    notes: text(2000),
    pickup: z.boolean().optional(),
  }),
  method: z.enum(["invoice", "bank_transfer"]),
  fee: text(20).nullable(),
});

export type DraftView = { customerId: string; data: OrderDraftData; savedBy: string | null; updatedAt: string };

/** Every draft, newest first, with who saved it. */
export async function listDrafts(db: DB): Promise<(DraftView & { customer: string; code: string })[]> {
  const rows = await db
    .select({ customerId: orderDrafts.customerId, data: orderDrafts.data, savedBy: users.name, updatedAt: orderDrafts.updatedAt, customer: customers.name, code: customers.code })
    .from(orderDrafts)
    .innerJoin(customers, eq(customers.id, orderDrafts.customerId))
    .leftJoin(users, eq(users.id, orderDrafts.savedBy))
    .orderBy(desc(orderDrafts.updatedAt))
    .limit(200);
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
}
