"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cleanAbn } from "@/lib/abn";
import { attempt } from "@/lib/action";
import { assertCustomer, assertCustomerThemselves, getCurrentCustomer } from "@/lib/auth/dal";
import { hashPassword, passwordStamp } from "@/lib/auth/password";
import { SESSION_COOKIE, sessionCookieOptions, signSession } from "@/lib/auth/session";
import { countAttempt } from "@/lib/auth/throttle";
import { checkPromo } from "@/lib/promo-codes";
import { type DB, getDb } from "@/lib/db";
import { accountOpened, accountRequested, orderChangedByCustomer, orderConfirmed } from "@/lib/notify";
import { cartItems, customerAddresses, customers, favourites, orders, type PaymentMethod, products, salesOrderItems, salesOrders, users } from "@/lib/db/schema";
import { FieldError, getSettings, UserError } from "@/lib/planning";
import { allowedMethods, canSeePrices, getCart, listCatalog, pickupAddress, placeOrder, type Quote, quote, toPay, usualItems } from "@/lib/shop";
import { assertCanOrder, isHeld } from "@/lib/holds";
import { changeMyOrder, type MyLine } from "@/lib/customer-order-edit";
import { productImageUrl } from "@/lib/product-image";
import { bindInlineSession, inlineSession, openCardSession, openInlineSession } from "@/lib/payments";
import { awaitingCard } from "@/lib/money";
import { cancelAndRefund } from "@/lib/refunds";
import { askForReturn, type ReturnRequest } from "@/lib/return-requests";
import { readUnsubscribeToken } from "@/lib/restock";
import { optOut, optOutByCode, recordConsent, setOwnTexts } from "@/lib/sms-campaigns";
import { auMobile, showMobile } from "@/lib/sms-text";
import { readLeaveBehindRef } from "@/lib/leave-behind";
import { stripeEmbedded, stripeEnabled } from "@/lib/stripe";
import { geocodeOrderIds } from "@/lib/sync";
import { locateCustomersLater } from "@/lib/customer-locations";
import { inputToMinutes, todayIn } from "@/lib/time";
import { asSold, cartonSize } from "@/lib/stock-units";
import { cleanSource } from "@/lib/visit-source";

const MAX_QTY = 9999;

function revalidateShop() {
  revalidatePath("/cart");
  revalidatePath("/", "layout");
}

type CartAdd = { productId: string; qty: number; byCarton?: boolean };

/**
 * `qty` is whole cartons for `byCarton` lines (products with a carton size), otherwise units. One
 * line per product: adding cartons to a line of loose units (or the other way) makes it all units.
 */
async function addLines(customerId: string, lines: CartAdd[], mode: "add" | "set") {
  const db = await getDb();
  const ids = lines.map((l) => l.productId);
  const [sizes, have] = ids.length
    ? await Promise.all([
        db.select({ id: products.id, packSize: products.packSize, unit: products.unit }).from(products).where(inArray(products.id, ids)),
        db.select().from(cartItems).where(and(eq(cartItems.customerId, customerId), inArray(cartItems.productId, ids))),
      ])
    : [[], []];
  for (const { productId, qty, byCarton } of lines) {
    const q = Math.min(MAX_QTY, Math.max(0, Math.round(qty)));
    if (mode === "set" && q === 0) {
      await db.delete(cartItems).where(and(eq(cartItems.customerId, customerId), eq(cartItems.productId, productId)));
      continue;
    }
    if (q === 0) continue;
    const size = sizes.find((x) => x.id === productId);
    const per = size ? cartonSize(size.packSize, size.unit) : null;
    let next = { qty: q, byCarton: !!byCarton && per !== null };
    const old = have.find((h) => h.productId === productId);
    if (mode === "add" && old) {
      const units = (l: { qty: number; byCarton: boolean }) => (l.byCarton && per ? l.qty * per : l.qty);
      next = old.byCarton === next.byCarton ? { ...next, qty: old.qty + q } : { qty: units(old) + units(next), byCarton: false };
    }
    next.qty = Math.min(MAX_QTY, next.qty);
    const line = { ...next, updatedAt: new Date() };
    await db
      .insert(cartItems)
      .values({ customerId, productId, ...line })
      .onConflictDoUpdate({ target: [cartItems.customerId, cartItems.productId], set: line });
  }
}

export async function addToCart(productId: string, qty: number, byCarton = false) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
    const db = await getDb();
    const [p] = await db.select({ id: products.id, name: products.name, minQty: products.minQty, stock: products.stock }).from(products).where(and(eq(products.id, productId), eq(products.active, true))).limit(1);
    if (!p) throw new UserError("This product isn't available.");
    // Sold out since the page was opened.
    if (p.stock <= 0) throw new UserError(`${p.name} is out of stock.`);
    await addLines(customer.id, [{ productId, qty: Math.max(qty, 1), byCarton }], "add");
    revalidateShop();
    return { message: `${p.name} added to cart` };
  });
}

export async function setCartQty(productId: string, qty: number, byCarton = false) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    await addLines(customer.id, [{ productId, qty, byCarton }], "set");
    revalidateShop();
  });
}

/** Adds a product to the customer's own list ("My list"), or takes it off. */
export async function setFavourite(productId: string, on: boolean) {
  return attempt(async () => {
    const { user, customer } = await assertCustomer();
    const db = await getDb();
    if (on) {
      const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, productId), eq(products.active, true))).limit(1);
      if (!p) throw new UserError("This product isn't available.");
      await db.insert(favourites).values({ customerId: customer.id, productId, addedBy: user.actingFor ? user.id : null }).onConflictDoNothing();
    } else {
      await db.delete(favourites).where(and(eq(favourites.customerId, customer.id), eq(favourites.productId, productId)));
    }
    revalidatePath("/portal/list");
    return { message: on ? "Saved to My list" : "Removed from My list" };
  });
}

/** Several products at once (My list), each at least its minimum order. What has sold out since the page was opened stays out, and is named. */
export async function addManyToCart(lines: CartAdd[]) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
    const wanted = lines.filter((l) => Number.isFinite(l.qty) && l.qty > 0).slice(0, 200);
    if (!wanted.length) throw new UserError("Enter a quantity for at least one product.");
    const db = await getDb();
    const found = await db
      .select({ id: products.id, name: products.name, minQty: products.minQty, stock: products.stock })
      .from(products)
      .where(and(eq(products.active, true), inArray(products.id, wanted.map((l) => l.productId))));
    const ok = wanted.flatMap((l) => {
      const p = found.find((f) => f.id === l.productId && f.stock > 0);
      // A carton is at least one carton; loose units at least the minimum.
      return p ? [{ productId: p.id, qty: l.byCarton ? l.qty : Math.max(l.qty, p.minQty), byCarton: !!l.byCarton }] : [];
    });
    const soldOut = found.filter((f) => f.stock <= 0).map((f) => f.name).join(", ");
    // The page they're on still shows these in stock.
    if (soldOut) revalidatePath("/portal", "layout");
    if (!ok.length) throw new UserError(soldOut ? `Out of stock: ${soldOut}` : "None of those products are available any more.");
    await addLines(customer.id, ok, "add");
    revalidateShop();
    const added = ok.length === 1 ? "1 product added to cart" : `${ok.length} products added to cart`;
    return { message: soldOut ? `${added}. Out of stock, not added: ${soldOut}` : added, data: { units: ok.reduce((t, l) => t + l.qty, 0) } };
  });
}

/** Quick order: one "SKU quantity" per line, e.g. "FP-10001 5". */
export async function quickOrder(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
    const wanted = String(form.get("lines") ?? "")
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        // "FP-1001 5", or "FP-1001 2 ctn" for whole cartons.
        const m = /^(\S+)[\s,;x×*]+(\d+)\s*(ctns?|cartons?|箱)?$/i.exec(l) ?? /^(\S+)$/.exec(l);
        return m ? { sku: m[1].toUpperCase(), qty: m[2] ? Number(m[2]) : 1, byCarton: !!m[3], raw: l } : { sku: "", qty: 0, byCarton: false, raw: l };
      });
    if (!wanted.length) throw new UserError("Enter at least one SKU.");
    const db = await getDb();
    const found = await db
      .select({ id: products.id, sku: products.sku, name: products.name, minQty: products.minQty, packSize: products.packSize, unit: products.unit })
      .from(products)
      .where(and(eq(products.active, true), inArray(sql`upper(${products.sku})`, wanted.map((w) => w.sku).filter(Boolean))));
    const missing = wanted.filter((w) => !found.some((f) => f.sku.toUpperCase() === w.sku));
    if (missing.length) throw new UserError(`Not found: ${missing.map((m) => m.raw).join(", ")}`);
    const noCarton = wanted.filter((w) => {
      const p = found.find((f) => f.sku.toUpperCase() === w.sku)!;
      return w.byCarton && !cartonSize(p.packSize, p.unit);
    });
    if (noCarton.length) throw new UserError(`Not sold by the carton: ${noCarton.map((m) => m.raw).join(", ")}`);
    await addLines(
      customer.id,
      wanted.map((w) => {
        const p = found.find((f) => f.sku.toUpperCase() === w.sku)!;
        return { productId: p.id, qty: w.byCarton ? w.qty : Math.max(w.qty, p.minQty), byCarton: w.byCarton };
      }),
      "add",
    );
    revalidateShop();
    return { message: `${wanted.length} item${wanted.length === 1 ? "" : "s"} added to cart` };
  });
}

export type CartSnapshot = {
  lines: {
    id: string;
    sku: string;
    name: string;
    packSize: string;
    unit: string;
    category: string;
    hasImage: boolean;
    imageAt: string;
    qty: number;
    minQty: number;
    byCarton: boolean;
    per: number | null;
    units: number;
    priceCents: number | null;
    cartonPriceCents: number | null;
    lineCents: number;
    issue: string | null;
  }[];
  subtotalCents: number;
  deliveryFeeCents: number;
  gstCents: number;
  totalCents: number;
  /** Free delivery from this subtotal (0 = no threshold or delivery is always free). */
  freeOverCents: number;
  minOrderCents: number;
  belowMinimum: boolean;
  /** Prices are hidden until the account is approved. */
  priced: boolean;
  /** The office has locked the account: the cart can't be checked out. */
  held: boolean;
  /** Customers can collect from the warehouse (free) instead: there's a business address to collect from. */
  pickup: boolean;
};

/** The cart for the slide-in cart panel: its lines and totals. */
export async function cartSnapshot(): Promise<CartSnapshot | null> {
  const viewer = await getCurrentCustomer();
  if (!viewer) return null;
  const db = await getDb();
  const [lines, s] = await Promise.all([getCart(db, viewer.customer), getSettings(db)]);
  const q = quote(lines, s);
  return {
    lines: lines.map((l) => ({
      id: l.id,
      sku: l.sku,
      name: l.name,
      packSize: l.packSize,
      unit: l.unit,
      category: l.category,
      hasImage: l.hasImage,
      imageAt: new Date(l.imageAt).toISOString(),
      qty: l.qty,
      minQty: l.minQty,
      byCarton: l.byCarton,
      per: l.per,
      units: l.units,
      priceCents: l.priceCents,
      cartonPriceCents: l.cartonPriceCents,
      lineCents: l.lineCents,
      issue: l.issue,
    })),
    subtotalCents: q.subtotalCents,
    deliveryFeeCents: q.deliveryFeeCents,
    gstCents: q.gstCents,
    totalCents: q.totalCents,
    freeOverCents: s.deliveryFeeCents > 0 ? s.freeDeliveryOverCents : 0,
    minOrderCents: s.minOrderCents,
    belowMinimum: q.belowMinimum,
    priced: canSeePrices(viewer.customer),
    held: isHeld(viewer.customer),
    pickup: !!pickupAddress(s),
  };
}

/** Puts everything from a past order back in the cart (still-available products only). */
export async function reorder(salesOrderId: string) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    const db = await getDb();
    const [so] = await db
      .select({ id: salesOrders.id })
      .from(salesOrders)
      .where(and(eq(salesOrders.id, salesOrderId), eq(salesOrders.customerId, customer.id)))
      .limit(1);
    if (!so) throw new UserError("Order not found.");
    const items = await db
      .select({ productId: salesOrderItems.productId, qty: salesOrderItems.qty, unit: salesOrderItems.unit, unitPriceCents: salesOrderItems.unitPriceCents, perCarton: salesOrderItems.perCarton, cartonPriceCents: salesOrderItems.cartonPriceCents })
      .from(salesOrderItems)
      .innerJoin(products, eq(products.id, salesOrderItems.productId))
      .where(and(eq(salesOrderItems.salesOrderId, so.id), eq(products.active, true)));
    if (!items.length) throw new UserError("None of these products are available any more.");
    // Cartons again for lines that were ordered by the carton.
    await addLines(
      customer.id,
      items.map((i) => {
        const sold = asSold(i);
        return { productId: i.productId!, qty: sold.qty, byCarton: sold.units !== null };
      }),
      "add",
    );
    revalidateShop();
    return { message: "Added to cart" };
  });
}

const str = (f: FormData, k: string, max = 300) => {
  const v = String(f.get(k) ?? "").trim().slice(0, max);
  return v || null;
};

/** Codes a customer can try in a while: plenty for typing one wrong, too few to guess with. */
const PROMO_TRIES = 20;

/** A promotion code typed at checkout: what the cart comes to with it, delivered and collected. Nothing is used up until the order is placed. */
export async function applyPromoCode(code: string) {
  return attempt<{ code: string; quote: Quote; pickupQuote: Quote }>(async () => {
    const { customer } = await assertCustomer();
    if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
    if (!String(code ?? "").trim()) throw new UserError("Enter a promo code.");
    const db = await getDb();
    if ((await countAttempt(db, [{ key: `promo:${customer.id}`, max: PROMO_TRIES }])) > 0) throw new UserError("Too many tries. Please wait a few minutes and try again.");
    const [lines, s] = await Promise.all([getCart(db, customer), getSettings(db)]);
    if (!lines.length) throw new UserError("Your cart is empty.");
    const promo = await checkPromo(db, customer, String(code), quote(lines, s).subtotalCents, todayIn(s.timezone));
    return { data: { code: promo.code, quote: quote(lines, s, { promo }), pickupQuote: quote(lines, s, { pickup: true, promo }) } };
  });
}

/**
 * Card fields for the checkout page, for what this cart comes to now. No order yet, and nothing is
 * held: that happens when they press Pay.
 */
export async function startCardPayment(useCredit: boolean, pickup = false, promoCode: string | null = null) {
  return attempt<{ sessionId: string; clientSecret: string; amountCents: number }>(async () => {
    const { user, customer } = await assertCustomer();
    if (!stripeEmbedded() || !canSeePrices(customer) || !allowedMethods(customer, true).includes("card")) throw new UserError("Card payments aren't available right now.");
    assertCanOrder(customer);
    const db = await getDb();
    const [lines, s] = await Promise.all([getCart(db, customer), getSettings(db)]);
    if (!lines.length) throw new UserError("Your cart is empty.");
    const promo = promoCode ? await checkPromo(db, customer, String(promoCode), quote(lines, s).subtotalCents, todayIn(s.timezone)) : null;
    const { toPayCents } = await toPay(db, customer, quote(lines, s, { pickup: pickup === true, promo }), useCredit === true);
    if (toPayCents <= 0) throw new UserError("This order doesn't need paying.");
    return { data: { ...(await openInlineSession(customer.id, toPayCents, customer.email ?? user.email, await requestOrigin())), amountCents: toPayCents } };
  });
}

/** Places the order. With card fields on the page (`cardSession`) it comes back with the order to charge; otherwise it moves on to the next page. */
export async function checkout(_prev: unknown, form: FormData) {
  return attempt<{ orderId: string; number: string; paid?: boolean }>(async () => {
    const { user, customer } = await assertCustomer();
    const db = await getDb();
    const s = await getSettings(db);
    // Before anything is charged or placed.
    assertCanOrder(customer);
    const method = String(form.get("method")) as PaymentMethod;
    // Collected from the warehouse: who collects is still asked; the address is the warehouse's.
    const pickup = form.get("fulfil") === "pickup";
    const recipient = str(form, pickup ? "collector" : "recipient", 120);
    const address = pickup ? "" : str(form, "address", 300);
    const idempotencyKey = str(form, "idempotencyKey", 80);
    if (!idempotencyKey) throw new UserError("Please reload the page and try again.");
    // An owner who switched shops in another tab: never this shop's page with the other one's cart.
    if (str(form, "shop", 40) !== customer.id) throw new UserError(`You're now ordering for ${customer.name}. Go back to the cart and check it before placing the order.`);
    if (!recipient) throw new UserError(pickup ? "Enter who will collect the order." : "Enter who will receive the delivery.");
    if (!address && !pickup) throw new UserError("Enter the delivery address.");
    const windowStartMin = pickup ? null : inputToMinutes(str(form, "windowStart"));
    const windowEndMin = pickup ? null : inputToMinutes(str(form, "windowEnd"));
    if (windowStartMin !== null && windowEndMin !== null && windowStartMin >= windowEndMin) throw new UserError("The delivery window must end after it starts.");

    // Card fields on the page: checked before anything is placed. A second try (the first card was
    // declined) finds the order it already has.
    const cardSession = method === "card" ? str(form, "cardSession", 200) : null;
    const [earlier] = await db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.idempotencyKey, idempotencyKey), eq(salesOrders.customerId, customer.id)))
      .limit(1);
    const session = cardSession ? await inlineSession(cardSession, customer.id, earlier?.id ?? null) : null;

    const so = await placeOrder(
      db,
      customer,
      user.id,
      {
        idempotencyKey,
        method,
        deliveryDate: String(form.get("deliveryDate") ?? ""),
        recipient,
        phone: str(form, pickup ? "collectorPhone" : "phone", 40),
        address: address ?? "",
        instructions: pickup ? null : str(form, "instructions", 500),
        windowStartMin,
        windowEndMin,
        notes: str(form, "notes", 1000),
        pickup,
        useCredit: form.get("useCredit") === "on",
        promoCode: str(form, "promoCode", 60),
        ...(session ? { expectToPayCents: session.amount_total ?? -1 } : {}),
      },
      s,
      stripeEnabled(),
    );

    if (!pickup && address && form.get("saveAddress") === "on" && !earlier) {
      await db.insert(customerAddresses).values({ customerId: customer.id, label: str(form, "addressLabel", 60) ?? "", recipient, phone: str(form, "phone", 40), address, instructions: str(form, "instructions", 500) });
    }
    // A pickup isn't located: it never goes on the map.
    if (so.deliveryOrderId && !so.pickup) {
      const id = so.deliveryOrderId;
      after(async () => geocodeOrderIds(await getDb(), [id]));
    }
    // Card orders are confirmed (and emailed) once the payment comes through.
    if (so.status === "confirmed" && !earlier) after(() => orderConfirmed(so.id, { office: true }));
    // A customer who must pay first, paying by bank transfer: told how to pay; the office is told too.
    else if (so.status === "pending" && so.paymentMethod === "bank_transfer" && !earlier) after(() => orderConfirmed(so.id, { office: true, awaitingPayment: true }));
    if (session && so.paymentMethod === "card") {
      if (session.status === "complete") return { data: { orderId: so.id, number: so.number, paid: true } };
      if (so.status === "cancelled") throw new UserError("This order timed out and was cancelled. Please order again.");
      await bindInlineSession(so, session);
      // Nothing is refreshed yet: the page has the card fields on it, and the cart it shows is now this order.
      return { data: { orderId: so.id, number: so.number } };
    }
    revalidateShop();
    revalidatePath("/admin/sales");

    if (awaitingCard(so)) {
      // Opened now either way, so its 30-minute expiry releases the stock if the customer walks away.
      const session = await openCardSession(so, customer.email ?? user.email, await requestOrigin());
      redirect(stripeEmbedded() ? `/checkout/pay?order=${so.id}` : session.url!);
    }
    // Redirect from the action: re-rendering /checkout with the now-empty cart would bounce to /cart.
    redirect(`/checkout/done?order=${so.id}`);
  });
}

/**
 * Customers can cancel until the warehouse starts picking. What they paid online goes back to how
 * they paid, or to their store credit (`to` "credit"), which is there at once.
 */
export async function cancelMyOrder(salesOrderId: string, to: "original" | "credit" = "original") {
  return attempt(async () => {
    const { user, customer } = await assertCustomer();
    const db = await getDb();
    const [so] = await db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.id, salesOrderId), eq(salesOrders.customerId, customer.id)))
      .limit(1);
    if (!so) throw new UserError("Order not found.");
    if (so.status === "cancelled") return { message: "Already cancelled" };
    if (so.paidCents > 0) throw new UserError("We've received a payment for this order. Please call us to cancel it.");
    if (so.fulfilment !== "new") throw new UserError("We've started packing this order. Please call us to change it.");
    if (so.deliveryOrderId) {
      const [d] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, so.deliveryOrderId)).limit(1);
      if (d && d.status !== "pending" && d.status !== "planned") throw new UserError("This order is already on its way.");
    }
    const r = await cancelAndRefund(db, so, { to: to === "credit" ? "credit" : "original", by: user.id });
    revalidatePath("/portal", "layout");
    revalidatePath("/admin/sales");
    return {
      message: !r.to
        ? "Order cancelled"
        : r.to === "credit"
          ? "Cancelled. The money is in your store credit now."
          : r.sent
            ? "Cancelled. Your refund is on its way to how you paid."
            : "Cancelled. Your refund needs a hand from us: we've been told, and will send it.",
    };
  });
}

/**
 * The customer changes their own order on the day they placed it: add, take off, change how many.
 * `seen` is the version their page showed, so a change the office made meanwhile isn't overwritten.
 */
export async function changeOrder(salesOrderId: string, lines: MyLine[], seen: string) {
  return attempt(async () => {
    const { user, customer } = await assertCustomer();
    const db = await getDb();
    const r = await changeMyOrder(db, customer, user.id, String(salesOrderId), { lines, seen: String(seen ?? ""), byStaff: !!user.actingFor }, await getSettings(db));
    if (!r.changed) return { message: "Nothing to change" };
    // The office needn't be told of its own change.
    if (!user.actingFor) after(() => orderChangedByCustomer(salesOrderId, r.detail));
    revalidatePath("/portal", "layout");
    revalidatePath("/admin/sales");
    revalidatePath(`/admin/sales/${salesOrderId}`);
    revalidatePath("/admin/products");
    revalidatePath("/", "layout");
    return { message: `Order ${r.number} updated` };
  });
}

/** A product the customer can add to an order they're changing, at their own price. */
export type AddableProduct = {
  id: string;
  sku: string;
  name: string;
  packSize: string;
  unit: string;
  minQty: number;
  stock: number;
  gst: boolean;
  priceCents: number;
  cartonPriceCents: number | null;
  per: number | null;
  image: string | null;
};

/** Products to add while changing an order: matches for `q`, or (with no words) what they usually buy. */
export async function productsToAdd(q: string) {
  return attempt<AddableProduct[]>(async () => {
    const { customer } = await assertCustomer();
    if (!canSeePrices(customer)) throw new UserError("Your account is waiting for approval.");
    const db = await getDb();
    const words = String(q ?? "").trim().slice(0, 60);
    const found = words.length >= 2 ? await listCatalog(db, customer, { q: words, limit: 12, inStockFirst: true }) : words ? [] : await usualItems(db, customer, 12);
    return {
      data: found.flatMap((p) =>
        p.priceCents === null
          ? []
          : [{ id: p.id, sku: p.sku, name: p.name, packSize: p.packSize, unit: p.unit, minQty: p.minQty, stock: p.stock, gst: p.gst, priceCents: p.priceCents, cartonPriceCents: p.cartonPriceCents, per: cartonSize(p.packSize, p.unit), image: p.hasImage ? productImageUrl(p) : null }],
      ),
    };
  });
}

/** After delivery: asks to send goods back. Nothing moves until the office says yes and the goods are in. */
export async function requestReturn(salesOrderId: string, r: ReturnRequest) {
  return attempt(async () => {
    const { user, customer } = await assertCustomer();
    const made = await askForReturn(await getDb(), { customerId: customer.id, userId: user.id, salesOrderId: String(salesOrderId), request: r });
    revalidatePath(`/portal/orders/${salesOrderId}`);
    revalidatePath("/admin/customer-returns");
    return { message: `${made.returnNumber}: we'll email you once we've looked at it` };
  });
}

export async function deleteAddress(id: string) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    const db = await getDb();
    await db.delete(customerAddresses).where(and(eq(customerAddresses.id, id), eq(customerAddresses.customerId, customer.id)));
    revalidatePath("/portal/addresses");
  });
}

/**
 * Self sign-up for businesses. The account can browse straight away; prices and ordering open once
 * staff approve it. From a salesperson's leave-behind (`ref`), the account is theirs to look after;
 * one printed for a particular store joins that store's record (keeping its approval) rather than
 * adding it again.
 */
export async function registerCustomer(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const business = str(form, "business", 120);
    const name = str(form, "name", 120);
    const email = (str(form, "email", 200) ?? "").toLowerCase();
    const password = String(form.get("password") ?? "");
    if (str(form, "website")) throw new UserError("Please try again.");
    if (!business || !name) throw new UserError("Enter your business and your name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Enter a valid email address.");
    if (password.length < 8) throw new UserError("Choose a password of at least 8 characters.");
    if (!str(form, "abn")) throw new FieldError("Enter your ABN.", "abn");
    const abn = cleanAbn(str(form, "abn"));
    if (!abn) throw new FieldError("That isn't a valid ABN. Check its 11 digits.", "abn");

    const db = await getDb();
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    if ((await countAttempt(db, [{ key: `register:${ip}`, max: 5 }])) > 0) throw new UserError("Too many sign-ups from this network. Please try again later.");
    const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (taken) throw new UserError("An account with this email already exists. Sign in instead. Opening another shop? Contact us and we'll add it to your account.");
    const ref = await readLeaveBehindRef(db, str(form, "ref", 40));
    if (ref?.customer?.hasLogin) throw new UserError("Your business already has an account. Sign in instead, or ask us for a login of your own.");

    const details = { phone: str(form, "phone", 40), address: str(form, "address", 300), abn };
    const signupSource = cleanSource(str(form, "source"));
    const { user, customer } = await db.transaction(async (tx) => {
      let c: typeof customers.$inferSelect;
      if (ref?.customer) {
        // The store's own record: fill in what it's missing, keep what staff already have.
        [c] = await tx
          .update(customers)
          .set({
            email: sql`coalesce(${customers.email}, ${email})`,
            phone: sql`coalesce(${customers.phone}, ${details.phone})`,
            address: sql`coalesce(${customers.address}, ${details.address})`,
            abn: sql`coalesce(${customers.abn}, ${details.abn})`,
            registeredOnline: true,
            signupSource: sql`coalesce(${customers.signupSource}, ${signupSource})`,
            salesRepId: sql`coalesce(${customers.salesRepId}, ${ref.rep.id}::uuid)`,
          })
          .where(eq(customers.id, ref.customer.id))
          .returning();
      } else {
        [c] = await tx
          .insert(customers)
          .values({ name: business, email, ...details, approved: false, mustPayFirst: true, registeredOnline: true, signupSource, ...(ref ? { salesRepId: ref.rep.id, salesStage: "interested" as const } : {}) })
          .returning();
      }
      // Ticked by them: offers and reminders by text. (Their number's own opt-out, if any, still stands.)
      if (form.get("texts") === "on" && auMobile(details.phone)) {
        await tx.update(customers).set({ mobile: showMobile(auMobile(details.phone)!) }).where(eq(customers.id, c.id));
        await recordConsent(tx as unknown as DB, [c.id], true, "register", null);
      }
      const [u] = await tx.insert(users).values({ email, name, role: "customer", customerId: c.id, passwordHash: await hashPassword(password) }).returning();
      return { user: u, customer: c };
    });
    // Their customer code, which they can sign in with.
    after(() => accountOpened(customer.id, { pending: !customer.approved }));
    // An account that's already approved (a store staff set up) needs nothing from the office.
    if (!customer.approved) after(() => accountRequested({ id: customer.id, name: customer.name, contact: name, email, phone: customer.phone, address: customer.address, abn: customer.abn, source: customer.signupSource }));
    locateCustomersLater();
    const token = await signSession({ sub: user.id, role: "customer", name: user.name, driverId: null, stamp: passwordStamp(user.passwordHash) });
    (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions);
    revalidatePath("/admin/customers");
    revalidatePath("/admin/pipeline");
    return { message: "registered" };
  });
}

/** Where a card order that's still waiting for payment gets paid: our payment page, or Stripe's. */
export async function payPendingOrder(salesOrderId: string) {
  return attempt<{ redirect: string }>(async () => {
    const { user, customer, so } = await payableOrder(salesOrderId);
    if (stripeEmbedded()) return { data: { redirect: `/checkout/pay?order=${so.id}` } };
    const session = await openCardSession(so, customer.email ?? user.email, await requestOrigin());
    return { data: { redirect: session.url! } };
  });
}

/** The payment page's card form: the client secret of the order's open Stripe Checkout. */
export async function cardCheckoutSecret(salesOrderId: string) {
  return attempt<{ clientSecret: string; sessionId: string }>(async () => {
    if (!stripeEmbedded()) throw new UserError("Card payments aren't available right now.");
    const { user, customer, so } = await payableOrder(salesOrderId);
    const session = await openCardSession(so, customer.email ?? user.email, await requestOrigin());
    if (!session.client_secret) throw new Error(`Stripe session ${session.id} has no client secret`);
    return { data: { clientSecret: session.client_secret, sessionId: session.id } };
  });
}

/** The signed-in customer's own card order, still waiting for payment. */
async function payableOrder(salesOrderId: string) {
  const { user, customer } = await assertCustomer();
  if (!stripeEnabled()) throw new UserError("Card payments aren't available right now.");
  const db = await getDb();
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, salesOrderId), eq(salesOrders.customerId, customer.id)))
    .limit(1);
  if (!so || so.status !== "pending" || so.paymentMethod !== "card" || so.paymentStatus === "paid") throw new UserError("This order doesn't need paying.");
  return { user, customer, so };
}

async function requestOrigin() {
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
}

/** Customers keep their own contact details up to date. The business name stays with staff, since orders are matched on it. */
/** The customer's own "time to reorder" emails, on or off. */
export async function setMyRestockEmails(on: boolean) {
  return attempt(async () => {
    const { customer } = await assertCustomerThemselves();
    const db = await getDb();
    await db.update(customers).set({ restockEmails: on === true }).where(eq(customers.id, customer.id));
    revalidatePath("/portal/profile");
    return { message: on ? "Reorder reminders on" : "Reorder reminders off" };
  });
}

/** The customer's own texts (offers and reorder reminders), on or off, and the mobile they go to. */
export async function setMyTexts(on: boolean, mobile: string) {
  return attempt(async () => {
    const { customer } = await assertCustomerThemselves();
    await setOwnTexts(await getDb(), customer.id, on === true, String(mobile ?? ""));
    revalidatePath("/portal/profile");
    return { message: on ? "Texts on" : "Texts off" };
  });
}

/** The opt-out link in a text: no login needed, the link's code says which number. */
export async function optOutOfTexts(code: string) {
  return attempt(async () => {
    const db = await getDb();
    const m = await optOutByCode(db, String(code));
    if (!m) throw new UserError("This link isn't valid.");
    await optOut(db, m.phone, "link");
    return { message: "Done. You won't get any more texts from us." };
  });
}

/** "Turn them off" from the email's link: no login needed, the signed link says who. */
export async function unsubscribeRestock(token: string) {
  return attempt(async () => {
    const id = await readUnsubscribeToken(String(token));
    if (!id) throw new UserError("This link isn't valid any more. Sign in and turn reminders off on your profile.");
    const db = await getDb();
    await db.update(customers).set({ restockEmails: false }).where(eq(customers.id, id));
    return { message: "Reorder reminders turned off" };
  });
}

export async function updateMyBusiness(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const { customer } = await assertCustomer();
    const email = (str(form, "email", 200) ?? "").toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Enter a valid email address.");
    const db = await getDb();
    await db
      .update(customers)
      .set({ phone: str(form, "phone", 40), email: email || null, address: str(form, "address", 300), abn: str(form, "abn", 20) })
      .where(eq(customers.id, customer.id));
    revalidatePath("/portal", "layout");
    return { message: "Business details saved" };
  });
}
