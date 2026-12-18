import "server-only";
import { and, eq } from "drizzle-orm";
import type { DB } from "./db";
import { cartItems, customerPrices, customers, products } from "./db/schema";
import { cartonPrice, cartonSize } from "./stock-units";

// What customers have in their shopping carts and haven't ordered, for the back office.

export type CartRow = {
  productId: string;
  sku: string;
  name: string;
  packSize: string;
  /** As the customer chose it: whole cartons when `byCarton`, otherwise units. */
  qty: number;
  byCarton: boolean;
  unit: string;
  /** Units it comes to, for a carton line. */
  units: number;
  /** At the customer's own price, ex GST. */
  lineCents: number;
  /** Why it can't be ordered as it is. */
  issue: "inactive" | "out" | "short" | null;
  stock: number;
  /** Null for lines added before this was kept. */
  updatedAt: Date | null;
};

export type CustomerCart = {
  customer: { id: string; code: string; name: string; phone: string | null; held: boolean };
  lines: CartRow[];
  subtotalCents: number;
  /** The last change to the cart that's on record. */
  updatedAt: Date | null;
};

/** Every cart with something in it (or just one customer's), last changed first. */
export async function customerCarts(db: DB, customerId?: string): Promise<CustomerCart[]> {
  const rows = await db
    .select({
      customer: { id: customers.id, code: customers.code, name: customers.name, phone: customers.phone, heldAt: customers.heldAt },
      productId: products.id,
      sku: products.sku,
      name: products.name,
      packSize: products.packSize,
      unit: products.unit,
      stock: products.stock,
      active: products.active,
      listCents: products.priceCents,
      ownCartonCents: products.cartonPriceCents,
      ownCents: customerPrices.priceCents,
      qty: cartItems.qty,
      byCarton: cartItems.byCarton,
      updatedAt: cartItems.updatedAt,
    })
    .from(cartItems)
    .innerJoin(customers, eq(customers.id, cartItems.customerId))
    .innerJoin(products, eq(products.id, cartItems.productId))
    .leftJoin(customerPrices, and(eq(customerPrices.customerId, cartItems.customerId), eq(customerPrices.productId, cartItems.productId)))
    .where(customerId ? eq(cartItems.customerId, customerId) : undefined)
    .orderBy(products.name);
  const carts = new Map<string, CustomerCart>();
  for (const r of rows) {
    const { heldAt, ...c } = r.customer;
    let cart = carts.get(c.id);
    if (!cart) carts.set(c.id, (cart = { customer: { ...c, held: heldAt !== null }, lines: [], subtotalCents: 0, updatedAt: null }));
    // The same sums as the customer's own cart page (lib/shop getCart).
    const per = cartonSize(r.packSize, r.unit);
    const byCarton = r.byCarton && per !== null;
    const units = byCarton ? r.qty * per : r.qty;
    const price = r.ownCents ?? r.listCents;
    const carton = cartonPrice(price, per, r.ownCartonCents);
    const lineCents = byCarton && carton !== null ? r.qty * carton : price * units;
    cart.lines.push({
      productId: r.productId,
      sku: r.sku,
      name: r.name,
      packSize: r.packSize,
      qty: r.qty,
      byCarton,
      unit: r.unit,
      units,
      lineCents,
      issue: !r.active ? "inactive" : r.stock <= 0 ? "out" : units > r.stock ? "short" : null,
      stock: r.stock,
      updatedAt: r.updatedAt,
    });
    cart.subtotalCents += lineCents;
    if (r.updatedAt && (!cart.updatedAt || r.updatedAt > cart.updatedAt)) cart.updatedAt = r.updatedAt;
  }
  return [...carts.values()].sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0) || a.customer.name.localeCompare(b.customer.name));
}
