import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { after } from "next/server";
import type { DB } from "./db";
import {
  cartItems,
  customerPrices,
  customers,
  favourites,
  orders,
  type PaymentMethod,
  products,
  routeStops,
  salesOrderItems,
  salesOrderNo,
  salesOrders,
  type settings,
} from "./db/schema";
import { shiftDate } from "./dates";
import { aud } from "./money";
import { orderConfirmed } from "./notify";
import { gstFor, promoDiscount } from "./order-totals";
import { checkPromo } from "./promo-codes";
import { UserError } from "./planning";
import { fillWaiting, returnStock } from "./stock-allocation";
import { withStockContext } from "./stock-ledger";
import { listShopCategories } from "./category-store";
import { cartonPrice, cartonSize, formatCartons } from "./stock-units";
import { applyCreditToOrder, creditBalance, releaseOrderCredit } from "./credit";
import { firstOrderOfferFor, returnFirstOrderOffer, useFirstOrderOffer } from "./first-order-offer";
import { nowSecondsIn, todayIn } from "./time";
import { dueSql } from "./sale-payments";
import { assertCanOrder } from "./holds";
import { matchProducts, normSearch } from "./search-match";
import { siteInfo } from "@/app/(site)/site-info";

type Settings = typeof settings.$inferSelect;
export type Customer = typeof customers.$inferSelect;

// Every price a customer sees or pays is worked out here on the server from their
// own price list, never taken from the browser.

export type CatalogItem = {
  id: string;
  sku: string;
  name: string;
  category: string;
  description: string;
  packSize: string;
  unit: string;
  minQty: number;
  stock: number;
  hasImage: boolean;
  /** For the versioned (cacheable) photo URL. */
  imageAt: Date;
  featured: boolean;
  gst: boolean;
  /** null when the viewer can't see prices (signed out or not approved yet). */
  priceCents: number | null;
  listPriceCents: number | null;
  /**
   * A whole carton at this customer's price (see cartonPrice in stock-units); null when it can't be
   * ordered by the carton or prices are hidden.
   */
  cartonPriceCents: number | null;
  /** The carton's list price, to show a customer price below it. */
  listCartonPriceCents: number | null;
  /** On the signed-in customer's own list ("My list"). */
  favourite: boolean;
  /** Priced for signed-in staff: list prices to look at, nothing to order (staff have no cart). */
  staffView: boolean;
};

/** Prices are shown only to signed-in, approved, active customers (and staff, below). */
export const canSeePrices = (c: Customer | null) => !!c && c.approved && c.active;

/** Signed-in staff browsing the shop: they see list prices, but have no cart or customer prices. */
export const STAFF_VIEWER = { staff: true } as const;
/** Whoever is looking at the shop: a customer, staff, or a visitor (null). */
export type Shopper = Customer | typeof STAFF_VIEWER | null;
const isStaffViewer = (v: Shopper): v is typeof STAFF_VIEWER => !!v && "staff" in v;

const catalogColumns = {
  id: products.id,
  sku: products.sku,
  name: products.name,
  category: products.category,
  description: products.description,
  packSize: products.packSize,
  unit: products.unit,
  minQty: products.minQty,
  stock: products.stock,
  hasImage: sql<boolean>`${products.image} is not null`,
  imageAt: products.imageAt,
  featured: products.featured,
  gst: products.gst,
  priceCents: products.priceCents,
  ownCartonCents: products.cartonPriceCents,
};

async function withPrices(
  db: DB,
  rows: (Omit<CatalogItem, "listPriceCents" | "priceCents" | "cartonPriceCents" | "listCartonPriceCents" | "favourite" | "staffView"> & { priceCents: number; ownCartonCents: number | null })[],
  viewer: Shopper,
): Promise<CatalogItem[]> {
  if (isStaffViewer(viewer))
    return rows.map(({ ownCartonCents, ...r }) => {
      const carton = cartonPrice(r.priceCents, cartonSize(r.packSize, r.unit), ownCartonCents);
      return { ...r, listPriceCents: r.priceCents, cartonPriceCents: carton, listCartonPriceCents: carton, favourite: false, staffView: true };
    });
  const customer = viewer;
  const ids = rows.map((r) => r.id);
  // Their own prices and their list, looked up side by side.
  const [own, faves] = await Promise.all([
    canSeePrices(customer) && ids.length
      ? db
          .select()
          .from(customerPrices)
          .where(and(eq(customerPrices.customerId, customer!.id), inArray(customerPrices.productId, ids)))
      : [],
    customer && ids.length
      ? db
          .select({ productId: favourites.productId })
          .from(favourites)
          .where(and(eq(favourites.customerId, customer.id), inArray(favourites.productId, ids)))
      : [],
  ]);
  const fave = new Set(faves.map((f) => f.productId));
  // The product's own carton price never leaves the server as is: only what this viewer pays.
  if (!canSeePrices(customer))
    return rows.map(({ ownCartonCents: _, ...r }) => ({ ...r, priceCents: null, listPriceCents: null, cartonPriceCents: null, listCartonPriceCents: null, favourite: fave.has(r.id), staffView: false }));
  return rows.map(({ ownCartonCents, ...r }) => {
    const per = cartonSize(r.packSize, r.unit);
    const priceCents = own.find((p) => p.productId === r.id)?.priceCents ?? r.priceCents;
    return {
      ...r,
      listPriceCents: r.priceCents,
      priceCents,
      cartonPriceCents: cartonPrice(priceCents, per, ownCartonCents),
      listCartonPriceCents: cartonPrice(r.priceCents, per, ownCartonCents),
      favourite: fave.has(r.id),
      staffView: false,
    };
  });
}

export const SORTS = { name: "Name A–Z", "price-asc": "Price: low to high", "price-desc": "Price: high to low", newest: "Newest" } as const;
export type Sort = keyof typeof SORTS;

type CatalogFilter = { q?: string; category?: string; featured?: boolean; inStock?: boolean };

function catalogWhere(opts: CatalogFilter) {
  const q = opts.q?.trim();
  const where = [eq(products.active, true)];
  if (opts.inStock) where.push(gte(products.stock, 1));
  if (opts.category) where.push(eq(products.category, opts.category));
  if (opts.featured) where.push(eq(products.featured, true));
  // Every word somewhere (name, code, barcode, description, size or category), in any order;
  // a size typed as "50ml" also finds "50 ml". listCatalog puts the closest matches first.
  for (const word of q ? normSearch(q).replace(/[%_\\]/g, "").split(/\s+/).filter(Boolean).slice(0, 8) : []) {
    const spaced = word.replace(/^(\d+(?:\.\d+)?)([a-z]+)$/, "$1 $2");
    const forms = [...new Set([word, spaced])].map((w) => `%${w}%`);
    where.push(or(...forms.flatMap((like) => [ilike(products.name, like), ilike(products.sku, like), ilike(products.barcode, like), ilike(products.description, like), ilike(products.packSize, like), ilike(products.category, like)]))!);
  }
  return and(...where);
}

/** How many products the shop lists for these filters (the page shows them a batch at a time). */
export async function countCatalog(db: DB, opts: CatalogFilter = {}) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(products).where(catalogWhere(opts));
  return r?.n ?? 0;
}

/**
 * The shop's products. `inStockFirst` lists what can be delivered now before what's sold out,
 * whatever the sort (the shop shows out-of-stock products too, marked as such).
 */
export async function listCatalog(
  db: DB,
  customer: Shopper,
  opts: CatalogFilter & { sort?: Sort; limit?: number; inStockFirst?: boolean } = {},
) {
  const byPrice = opts.sort === "price-asc" || opts.sort === "price-desc";
  // A search without a chosen sort: every match is read, the closest first ("50ml" before "1050ml").
  const byFit = !!opts.q?.trim() && !opts.sort;
  const order = opts.sort === "newest" ? [desc(products.createdAt)] : opts.sort === "name" ? [asc(products.name)] : [asc(products.category), asc(products.name)];
  const rows = await db
    .select(catalogColumns)
    .from(products)
    .where(catalogWhere(opts))
    .orderBy(...(opts.inStockFirst ? [desc(sql`${products.stock} > 0`)] : []), ...order)
    // Price sorts use each customer's own price, so every match is priced and sorted, then cut.
    .limit(byPrice || byFit ? 20000 : (opts.limit ?? 200));
  const fitted = byFit ? matchProducts(rows, opts.q!, rows.length).concat(rows) : rows;
  // Matched in the database but not by the browser's rules (e.g. a word only in the barcode's middle): kept, last.
  const picked = byFit ? [...new Map(fitted.map((r) => [r.id, r])).values()].slice(0, opts.limit ?? 200) : rows;
  const priced = await withPrices(db, picked, customer);
  if (!byPrice) return priced;
  const dir = opts.sort === "price-asc" ? 1 : -1;
  const stocked = (p: (typeof priced)[number]) => (opts.inStockFirst && p.stock > 0 ? 0 : 1);
  priced.sort((a, b) => stocked(a) - stocked(b) || dir * ((a.priceCents ?? a.listPriceCents ?? 0) - (b.priceCents ?? b.listPriceCents ?? 0)));
  return priced.slice(0, opts.limit ?? 200);
}

export async function getProductBySku(db: DB, customer: Shopper, sku: string) {
  const [row] = await db
    .select(catalogColumns)
    .from(products)
    .where(and(eq(products.active, true), eq(products.sku, sku)))
    .limit(1);
  return row ? (await withPrices(db, [row], customer))[0] : null;
}

/** Most products the search box matches in the browser; above this it asks the server per search. */
export const SEARCH_INDEX_LIMIT = 3000;

/** Every active product's searchable fields (no prices), for instant suggestions in the browser. */
export async function searchIndex(db: DB) {
  const rows = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      category: products.category,
      packSize: products.packSize,
      barcode: products.barcode,
      hasImage: sql<boolean>`${products.image} is not null`,
      imageAt: products.imageAt,
    })
    .from(products)
    .where(eq(products.active, true))
    .orderBy(asc(products.category), asc(products.name))
    .limit(SEARCH_INDEX_LIMIT + 1);
  return { products: rows.slice(0, SEARCH_INDEX_LIMIT), complete: rows.length <= SEARCH_INDEX_LIMIT };
}

/**
 * Up to `limit` product photos for the home page, taken in turn from each category (no prices).
 * Featured products first, then a fixed order: editing a product doesn't change the home page.
 */
export async function posterPhotos(db: DB, categories: string[], limit = 3) {
  if (!categories.length) return [];
  const rows = await db
    .select({ id: products.id, sku: products.sku, name: products.name, category: products.category, imageAt: products.imageAt })
    .from(products)
    .where(and(eq(products.active, true), isNotNull(products.image), inArray(products.category, categories)))
    .orderBy(desc(products.featured), asc(products.createdAt), asc(products.sku))
    .limit(limit * categories.length * 2);
  const picked: (typeof rows)[number][] = [];
  for (let round = 0; picked.length < limit && round < limit; round++) {
    for (const c of categories) {
      const next = rows.filter((r) => r.category === c)[round];
      if (next && picked.length < limit) picked.push(next);
    }
  }
  return picked.map((r) => ({ ...r, hasImage: true }));
}

/** A category for the website: its products on sale (`n`), description and whether the menus list it. */
export type CategoryCount = { name: string; n: number; text: string; showInMenu: boolean };

/** Every category in menu order (Products → Categories), including ones with nothing on sale yet. */
export async function listCategories(db: DB): Promise<CategoryCount[]> {
  return (await listShopCategories(db)).map((c) => ({ name: c.name, n: c.n, text: c.description, showInMenu: c.showInMenu }));
}

/** Products this customer bought before, most recent first. */
/** A product on "My list": with the usual quantity (set by them or their salesperson) and whether staff put it there. */
export type ListedItem = CatalogItem & { listQty: number | null; fromRep: boolean };

/** The customer's own list, newest first, priced for them. */
export async function listFavourites(db: DB, customer: Customer): Promise<ListedItem[]> {
  const rows = await db
    .select({ ...catalogColumns, listQty: favourites.qty, addedBy: favourites.addedBy })
    .from(favourites)
    .innerJoin(products, eq(products.id, favourites.productId))
    .where(and(eq(favourites.customerId, customer.id), eq(products.active, true)))
    .orderBy(desc(favourites.createdAt));
  const priced = await withPrices(db, rows.map(({ listQty: _q, addedBy: _a, ...r }) => r), customer);
  return priced.map((p, i) => ({ ...p, listQty: rows[i].listQty, fromRep: rows[i].addedBy !== null }));
}

/** How many products are on the customer's list, and how many their salesperson put there. */
export async function listSize(db: DB, customerId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int`, fromRep: sql<number>`count(${favourites.addedBy})::int` })
    .from(favourites)
    .innerJoin(products, eq(products.id, favourites.productId))
    .where(and(eq(favourites.customerId, customerId), eq(products.active, true)));
  return { n: r?.n ?? 0, fromRep: r?.fromRep ?? 0 };
}

export async function recentlyBought(db: DB, customer: Customer, limit = 8) {
  const rows = await db
    .select({ productId: salesOrderItems.productId, last: sql<string>`max(${salesOrders.createdAt})` })
    .from(salesOrderItems)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
    .where(and(eq(salesOrders.customerId, customer.id), ne(salesOrders.status, "cancelled")))
    .groupBy(salesOrderItems.productId)
    .orderBy(desc(sql`max(${salesOrders.createdAt})`))
    .limit(limit);
  return catalogFor(db, customer, rows.map((r) => r.productId).filter((x): x is string => !!x));
}

/** These products, with this customer's prices, in the order given (ones no longer on sale are left out). */
export async function catalogFor(db: DB, customer: Customer, ids: string[]) {
  if (!ids.length) return [];
  const items = await db
    .select(catalogColumns)
    .from(products)
    .where(and(eq(products.active, true), inArray(products.id, ids)));
  const priced = await withPrices(db, items, customer);
  return ids.map((id) => priced.find((p) => p.id === id)).filter((x): x is CatalogItem => !!x);
}

/**
 * The customer's usual products for the order sheet: what they've ordered most often first, each
 * with the quantity on their latest order of it.
 */
export async function usualItems(db: DB, customer: Customer, limit = 40) {
  const rows = await db
    .select({
      productId: salesOrderItems.productId,
      orders: sql<number>`count(distinct ${salesOrders.id})::int`,
      lastQty: sql<number>`(array_agg(${salesOrderItems.qty} order by ${salesOrders.createdAt} desc))[1]`,
    })
    .from(salesOrderItems)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
    .where(and(eq(salesOrders.customerId, customer.id), ne(salesOrders.status, "cancelled"), sql`${salesOrderItems.productId} is not null`))
    .groupBy(salesOrderItems.productId)
    .orderBy(desc(sql`count(distinct ${salesOrders.id})`), desc(sql`max(${salesOrders.createdAt})`))
    .limit(limit);
  if (!rows.length) return [];
  const items = await db
    .select(catalogColumns)
    .from(products)
    .where(and(eq(products.active, true), inArray(products.id, rows.map((r) => r.productId!))));
  const priced = await withPrices(db, items, customer);
  return rows.flatMap((r) => {
    const p = priced.find((x) => x.id === r.productId);
    return p ? [{ ...p, lastQty: r.lastQty, timesOrdered: r.orders }] : [];
  });
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

/**
 * `qty` is what the customer chose: whole cartons when `byCarton`, otherwise units. `units` is the
 * stock it takes. A carton is charged at the customer's carton price (`cartonPriceCents`).
 */
export type CartLine = CatalogItem & { qty: number; byCarton: boolean; per: number | null; units: number; lineCents: number; issue: string | null };

export async function getCart(db: DB, customer: Customer) {
  const rows = await db.select().from(cartItems).where(eq(cartItems.customerId, customer.id));
  if (!rows.length) return [] as CartLine[];
  const items = await db
    .select({ ...catalogColumns, active: products.active })
    .from(products)
    .where(inArray(products.id, rows.map((r) => r.productId)))
    .orderBy(asc(products.name));
  const priced = await withPrices(db, items, customer);
  return priced.map((p): CartLine => {
    const row = rows.find((r) => r.productId === p.id)!;
    const per = cartonSize(p.packSize, p.unit);
    // A carton line for a product that no longer has a carton size counts as units.
    const byCarton = row.byCarton && per !== null;
    const units = byCarton ? row.qty * per : row.qty;
    const active = items.find((i) => i.id === p.id)!.active;
    const issue = !active
      ? "No longer available"
      : p.stock <= 0
        ? "Out of stock"
        : units > p.stock
          ? `Only ${byCarton ? formatCartons(p.stock, per) : p.stock} in stock`
          : units < p.minQty
            ? `Minimum order is ${p.minQty}`
            : null;
    const lineCents = byCarton && p.cartonPriceCents !== null ? row.qty * p.cartonPriceCents : (p.priceCents ?? 0) * units;
    return { ...p, qty: row.qty, byCarton, per, units, lineCents, issue };
  });
}

export type Quote = { subtotalCents: number; discountCents: number; deliveryFeeCents: number; gstCents: number; totalCents: number; belowMinimum: boolean };

/**
 * Totals for a cart: subtotal ex GST, delivery fee (free above the threshold, and always free when
 * the customer collects it from the warehouse), GST on taxable lines and delivery. A promotion
 * code (`promo`) comes off the goods before GST; free delivery and the minimum order go by what the
 * goods come to without it.
 */
export function quote(lines: { lineCents: number; gst: boolean }[], s: Settings, opts: { pickup?: boolean; promo?: { percentBp: number | null; amountCents: number | null } | null } = {}): Quote {
  const subtotalCents = lines.reduce((t, l) => t + l.lineCents, 0);
  const deliveryFeeCents = opts.pickup || subtotalCents === 0 || (s.freeDeliveryOverCents > 0 && subtotalCents >= s.freeDeliveryOverCents) ? 0 : s.deliveryFeeCents;
  const taxableCents = lines.filter((l) => l.gst).reduce((t, l) => t + l.lineCents, 0);
  const discountCents = opts.promo ? promoDiscount(opts.promo, subtotalCents) : 0;
  const gstCents = gstFor({ subtotalCents, taxableCents, discountCents, deliveryFeeCents });
  return { subtotalCents, discountCents, deliveryFeeCents, gstCents, totalCents: subtotalCents - discountCents + deliveryFeeCents + gstCents, belowMinimum: subtotalCents < s.minOrderCents };
}

/**
 * The shop's settings as they apply to one customer: one with fixed delivery days (set on their
 * customer page) is delivered on those, the cut-off staying the same. Everyone else: the shop's days.
 */
export function daysFor<S extends Pick<Settings, "deliveryDays">>(s: S, customer: { deliveryDays?: number[] | null } | null | undefined): S {
  const own = (customer?.deliveryDays ?? []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
  return own.length ? { ...s, deliveryDays: own } : s;
}

/**
 * The next delivery days an order placed now can go on, only on delivery weekdays: before today's
 * cut-off (e.g. 8am) today itself, the same day; after it, tomorrow at the earliest.
 */
export function deliveryDates(s: Pick<Settings, "timezone" | "orderCutoffMin" | "deliveryDays">, count = 10, now = new Date()) {
  const today = todayIn(s.timezone, now);
  const first = nowSecondsIn(s.timezone, now) < s.orderCutoffMin * 60 ? 0 : 1;
  const out: string[] = [];
  for (let d = first; out.length < count && d < 60; d++) {
    const date = shiftDate(today, d);
    const iso = ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    if (s.deliveryDays.includes(iso)) out.push(date);
  }
  return out;
}

/** Where customers collect pickup orders: the business address in Settings. Empty = no pickup offered. */
export function pickupAddress(s: Pick<Settings, "contactPhone" | "contactEmail" | "contactAddress" | "abn" | "openingHours">) {
  return siteInfo(s).address.trim();
}

export type DeliveryPromise = {
  /** Order cut-off, minutes after midnight. */
  cutoffMin: number;
  /** Still before today's cut-off (so "order by …" applies). */
  beforeCutoff: boolean;
  /** The first delivery day an order placed now can go on (YYYY-MM-DD). */
  day: string;
  today: boolean;
  tomorrow: boolean;
  deliveryFeeCents: number;
  freeDeliveryOverCents: number;
};

/** What the shop can promise about delivery right now ("order by 8am for delivery today"). */
export function deliveryPromise(
  s: Pick<Settings, "timezone" | "orderCutoffMin" | "deliveryDays" | "deliveryFeeCents" | "freeDeliveryOverCents">,
  now = new Date(),
): DeliveryPromise | null {
  const [day] = deliveryDates(s, 1, now);
  if (!day) return null;
  return {
    cutoffMin: s.orderCutoffMin,
    beforeCutoff: nowSecondsIn(s.timezone, now) < s.orderCutoffMin * 60,
    day,
    today: day === todayIn(s.timezone, now),
    tomorrow: day === shiftDate(todayIn(s.timezone, now), 1),
    deliveryFeeCents: s.deliveryFeeCents,
    freeDeliveryOverCents: s.freeDeliveryOverCents,
  };
}

export function allowedMethods(c: Customer, stripeOn: boolean): PaymentMethod[] {
  const m: PaymentMethod[] = [];
  if (stripeOn) m.push("card");
  m.push("bank_transfer");
  // Customers who must pay first never get invoice terms, whatever their payment terms say.
  if (c.paymentTerms !== "prepay" && !c.mustPayFirst) m.push("invoice");
  return m;
}

/** Unpaid balance on open invoice orders, for the credit limit check. */
export async function openBalance(db: DB, customerId: string) {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${dueSql}), 0)::int` })
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, customerId), ne(salesOrders.status, "cancelled"), eq(salesOrders.paymentStatus, "unpaid")));
  return r.n;
}

// ---------------------------------------------------------------------------
// Placing and cancelling orders
// ---------------------------------------------------------------------------

export type Checkout = {
  idempotencyKey: string;
  method: PaymentMethod;
  deliveryDate: string;
  recipient: string;
  phone: string | null;
  address: string;
  instructions: string | null;
  windowStartMin: number | null;
  windowEndMin: number | null;
  notes: string | null;
  /** Collected from the warehouse: no delivery fee; the address and time window are ignored. */
  pickup?: boolean;
  /** Take what the order costs off the customer's store credit first (as much as they have). */
  useCredit?: boolean;
  /** A promotion code: checked again as the order is placed, which is refused if it doesn't work. */
  promoCode?: string | null;
  /** What the customer was shown they'd pay (card fields on the page): if it has changed since, no order is placed. */
  expectToPayCents?: number;
};

export const dueIn = { prepay: 0, net7: 7, net14: 14, net30: 30 } as const;

/** What's left to pay once a first-order offer and (if used) store credit have come off. */
export async function toPay(db: DB, customer: Customer, totals: { subtotalCents: number; totalCents: number }, useCredit: boolean) {
  const offerCents = Math.min(await firstOrderOfferFor(db, customer, totals.subtotalCents), totals.totalCents);
  const creditCents = useCredit ? Math.min(Math.round((await creditBalance(db, customer.id)) * 100), totals.totalCents - offerCents) : 0;
  return { offerCents, creditCents, toPayCents: totals.totalCents - offerCents - creditCents };
}

/**
 * Creates the order in one transaction: re-prices the cart, reserves stock with a
 * conditional update (so two customers can't buy the last carton), writes the order and
 * clears the cart. Card orders stay pending until Stripe confirms payment, and so do bank
 * transfers from customers who must pay first (until staff record the money); the others are
 * confirmed straight away and go to the planner.
 */
export async function placeOrder(db: DB, customer: Customer, userId: string, c: Checkout, s: Settings, stripeOn: boolean) {
  const [existing] = await db.select().from(salesOrders).where(eq(salesOrders.idempotencyKey, c.idempotencyKey)).limit(1);
  if (existing) return existing;

  if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval. We'll email you once you can order.");
  assertCanOrder(customer);
  if (!allowedMethods(customer, stripeOn).includes(c.method)) throw new UserError("That payment method isn't available on your account.");
  // The shop doesn't ask for a day: an order goes on the next run we can make. A day passed in must still be one we deliver.
  // A customer with fixed delivery days (e.g. every Friday) goes on the next of those.
  const days = daysFor(s, customer);
  if (!c.deliveryDate) c = { ...c, deliveryDate: deliveryDates(days, 1)[0] };
  if (!deliveryDates(days).includes(c.deliveryDate)) throw new UserError("Choose one of the available delivery days.");
  // Collected from the warehouse: the order carries the warehouse's address, and no time window.
  if (c.pickup) {
    const at = pickupAddress(s);
    if (!at) throw new UserError("Pickup isn't available right now. Please choose delivery.");
    c = { ...c, address: at, instructions: null, windowStartMin: null, windowEndMin: null };
  }

  const lines = await getCart(db, customer);
  if (!lines.length) throw new UserError("Your cart is empty.");
  const problem = lines.find((l) => l.issue);
  if (problem) throw new UserError(`${problem.name}: ${problem.issue}.`);
  const subtotalCents = lines.reduce((t, l) => t + l.lineCents, 0);
  const today = todayIn(s.timezone);
  const promo = c.promoCode ? await checkPromo(db, customer, c.promoCode, subtotalCents, today) : null;
  const totals = quote(lines, s, { pickup: c.pickup, promo });
  if (totals.belowMinimum) throw new UserError(`The minimum order is $${(s.minOrderCents / 100).toFixed(2)} before GST.`);

  // A first-order offer comes off first, then store credit if they chose to use it. When those
  // cover everything there's nothing to charge a card for, so the order is confirmed straight
  // away (and recorded as a bank-transfer order, already paid).
  const { offerCents, creditCents, toPayCents } = await toPay(db, customer, totals, !!c.useCredit);
  if (c.expectToPayCents !== undefined && c.expectToPayCents !== toPayCents) throw new UserError("The total has changed. Reload the page and check it.");
  const method: PaymentMethod = toPayCents === 0 && c.method === "card" ? "bank_transfer" : c.method;

  if (method === "invoice" && customer.creditLimitCents !== null) {
    const balance = await openBalance(db, customer.id);
    if (balance + toPayCents > customer.creditLimitCents) {
      throw new UserError("This order would go over your account's credit limit. Please pay by card or bank transfer, or contact us.");
    }
  }

  const order = await db.transaction(async (tx) => {
    // The code's last use can't be taken by two orders at once: checked again with it locked.
    if (promo) await checkPromo(tx as unknown as DB, customer, promo.code, subtotalCents, today, true);
    await withStockContext(tx as unknown as DB, { type: "sale_reserved", note: `Online order · ${customer.name}`, by: userId }, async (t) => {
      for (const l of lines) {
        const ok = await t
          .update(products)
          .set({ stock: sql`${products.stock} - ${l.units}` })
          .where(and(eq(products.id, l.id), eq(products.active, true), gte(products.stock, l.units)))
          .returning({ id: products.id });
        if (!ok.length) throw new UserError(`${l.name} just sold out. Please update your cart.`);
      }
    });
    // Card orders wait for the card; a customer who must pay first waits for the bank transfer too
    // (staff record it, and that confirms the order). Nothing left to pay: confirmed now.
    const confirmed = method !== "card" && !(customer.mustPayFirst && toPayCents > 0);
    const [placed] = await tx
      .insert(salesOrders)
      .values({
        number: sql`'SO-' || nextval('${sql.raw(salesOrderNo.seqName!)}')`,
        customerId: customer.id,
        userId,
        status: confirmed ? "confirmed" : "pending",
        // Confirmed now: its tax invoice is issued now too (a pending one gets it when confirmed).
        ...(confirmed ? { invoiceStatus: "final" as const, invoicedAt: new Date() } : {}),
        // A code that takes everything off leaves nothing to pay.
        ...(totals.totalCents === 0 ? { paymentStatus: "paid" as const, paidAt: new Date() } : { paymentStatus: "unpaid" as const }),
        paymentMethod: method,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        ...(promo ? { promoCodeId: promo.id, promoCode: promo.code, promoPercentBp: promo.percentBp } : {}),
        deliveryFeeCents: totals.deliveryFeeCents,
        gstCents: totals.gstCents,
        totalCents: totals.totalCents,
        deliveryDate: c.deliveryDate,
        recipient: c.recipient,
        phone: c.phone,
        address: c.address,
        instructions: c.instructions,
        windowStartMin: c.windowStartMin,
        windowEndMin: c.windowEndMin,
        pickup: !!c.pickup,
        notes: c.notes,
        dueDate: method === "invoice" ? shiftDate(c.deliveryDate, dueIn[customer.paymentTerms]) : null,
        idempotencyKey: c.idempotencyKey,
      })
      .returning();
    // In the same transaction: if the credit was spent elsewhere meanwhile, no order is placed.
    let so = placed;
    if (offerCents > 0) await useFirstOrderOffer(tx as unknown as DB, placed, offerCents, userId);
    if (creditCents > 0) await applyCreditToOrder(tx as unknown as DB, placed.id, creditCents, userId);
    if (offerCents > 0 || creditCents > 0) [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, placed.id));
    await tx.insert(salesOrderItems).values(
      lines.map((l) => ({
        salesOrderId: so.id,
        productId: l.id,
        sku: l.sku,
        name: l.name,
        packSize: l.packSize,
        unit: l.unit,
        // A carton line keeps its carton price; its unit price is that shared out (as staff orders do).
        unitPriceCents: l.byCarton ? Math.round(l.cartonPriceCents! / l.per!) : l.priceCents!,
        qty: l.units,
        gst: l.gst,
        lineCents: l.lineCents,
        perCarton: l.byCarton ? l.per : null,
        cartonPriceCents: l.byCarton ? l.cartonPriceCents : null,
      })),
    );
    await tx.delete(cartItems).where(eq(cartItems.customerId, customer.id));
    return confirmed ? { ...so, deliveryOrderId: await createDeliveryOrder(tx as unknown as DB, so, customer, lines.map((l) => ({ qty: l.units }))) } : so;
  });
  return order;
}

/** The stop the planner routes. Same number as the sales order so drivers and customers see one reference. */
export async function createDeliveryOrder(db: DB, so: typeof salesOrders.$inferSelect, customer: Customer, lines?: { qty: number }[]) {
  const qty = lines ? lines.reduce((t, l) => t + l.qty, 0) : await itemCount(db, so.id);
  const [row] = await db
    .insert(orders)
    .values({
      orderNumber: so.number,
      deliveryDate: so.deliveryDate,
      customerName: customer.name,
      phone: so.phone,
      address: so.address,
      windowStartMin: so.windowStartMin,
      windowEndMin: so.windowEndMin,
      demand: Math.max(1, qty),
      notes: [so.recipient && `${so.pickup ? "Collected by" : "Deliver to"} ${so.recipient}`, so.instructions].filter(Boolean).join(" · ") || null,
      customerId: customer.id,
      source: "shop",
      pickup: so.pickup,
    })
    .onConflictDoNothing()
    .returning({ id: orders.id });
  // Already a delivery with this number and date (e.g. left over from before it was unlinked): use it.
  const id =
    row?.id ??
    (await db.select({ id: orders.id }).from(orders).where(and(eq(orders.orderNumber, so.number), eq(orders.deliveryDate, so.deliveryDate))).limit(1))[0]?.id;
  if (!id) return null;
  await db.update(salesOrders).set({ deliveryOrderId: id }).where(eq(salesOrders.id, so.id));
  return id;
}

/**
 * Confirmed shop orders for `fromDate` onwards that have lost their delivery (it was deleted,
 * or creating it failed) get one again, so they show up in Orders, Shipments and the planner.
 * One that had already been loaded goes back to "Packed": it's no longer on a van.
 * Returns the new delivery order ids, which still need their address located.
 */
export async function restoreMissingDeliveries(db: DB, fromDate: string) {
  const lost = await db
    .select({ so: salesOrders, customer: customers })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.status, "confirmed"), sql`${salesOrders.deliveryOrderId} is null`, gte(salesOrders.deliveryDate, fromDate)));
  const ids: string[] = [];
  for (const { so, customer } of lost) {
    const id = await createDeliveryOrder(db, so, customer);
    if (!id) continue;
    ids.push(id);
    if (so.fulfilment === "loaded") await db.update(salesOrders).set({ fulfilment: "packed" }).where(eq(salesOrders.id, so.id));
  }
  return ids;
}

async function itemCount(db: DB, salesOrderId: string) {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${salesOrderItems.qty}), 0)::int` })
    .from(salesOrderItems)
    .where(eq(salesOrderItems.salesOrderId, salesOrderId));
  return r.n;
}

/** Card payment succeeded (Stripe webhook or return page). Safe to call more than once. */
export async function markCardPaid(db: DB, salesOrderId: string) {
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).limit(1);
  if (!so || so.paymentStatus === "paid" || so.status === "cancelled") return so ?? null;
  const [customer] = await db.select().from(customers).where(eq(customers.id, so.customerId)).limit(1);
  const [updated] = await db
    .update(salesOrders)
    // Confirmed by the payment: its tax invoice is issued now.
    .set({ status: "confirmed", paymentStatus: "paid", paidAt: new Date(), invoiceStatus: "final", invoicedAt: new Date() })
    .where(and(eq(salesOrders.id, so.id), ne(salesOrders.paymentStatus, "paid")))
    .returning();
  if (updated && !updated.deliveryOrderId) await createDeliveryOrder(db, updated, customer);
  // Only the call that actually marked it paid sends the emails (webhook and return page can both get here).
  if (updated) after(() => orderConfirmed(updated.id, { office: true }));
  return updated ?? so;
}

/** Confirms a pending order without payment (e.g. staff accept it); its tax invoice is issued now. */
export async function confirmOrder(db: DB, salesOrderId: string) {
  const [so] = await db
    .update(salesOrders)
    .set({ status: "confirmed", invoiceStatus: "final", invoicedAt: new Date() })
    .where(and(eq(salesOrders.id, salesOrderId), eq(salesOrders.status, "pending")))
    .returning();
  if (!so) return;
  const [customer] = await db.select().from(customers).where(eq(customers.id, so.customerId)).limit(1);
  if (!so.deliveryOrderId) await createDeliveryOrder(db, so, customer);
}

/**
 * Cancels an order: gives the stock back and removes its delivery from the planner. Refused
 * once the van has left or it's been delivered, because the goods are no longer in the warehouse.
 */
export async function cancelOrder(db: DB, salesOrderId: string) {
  return db.transaction(async (tx) => {
    // Locked, so a payment being recorded right now is seen.
    const [so] = await tx.select().from(salesOrders).where(eq(salesOrders.id, salesOrderId)).for("update");
    if (!so) throw new UserError("Order not found.");
    if (so.status === "cancelled") return so;
    if (so.paidCents > 0) throw new UserError(`${aud(so.paidCents)} has been received for this order. Once it has gone back to the customer, remove the payment, then cancel.`);
    if (so.deliveryOrderId) {
      const [d] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, so.deliveryOrderId)).limit(1);
      if (d && (d.status === "dispatched" || d.status === "delivered")) {
        throw new UserError("This order is already out for delivery or delivered, so it can't be cancelled here.");
      }
      await tx.delete(routeStops).where(and(eq(routeStops.orderId, so.deliveryOrderId), eq(routeStops.status, "pending")));
      await tx.delete(orders).where(eq(orders.id, so.deliveryOrderId));
    }
    // Only what was actually reserved goes back; units still waiting for stock never left the shelf.
    const items = await tx.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id));
    for (const it of items) if (it.productId) await returnStock(tx as unknown as DB, it.productId, it.qty - it.backorderQty, { id: so.id, number: so.number, note: "Order cancelled" });
    // Store credit spent on it goes back to the customer; a first-order offer it used is open again.
    await releaseOrderCredit(tx as unknown as DB, so, 0, "Order cancelled", null);
    await returnFirstOrderOffer(tx as unknown as DB, so, null);
    const [updated] = await tx
      .update(salesOrders)
      .set({ status: "cancelled", cancelledAt: new Date(), deliveryOrderId: null })
      .where(eq(salesOrders.id, so.id))
      .returning();
    // The returned stock may be what another customer is waiting for.
    await fillWaiting(tx as unknown as DB, items.map((it) => it.productId));
    return updated;
  });
}
