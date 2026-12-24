"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { perCarton } from "@/lib/stock-units";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { type DB, getDb } from "@/lib/db";
import { cartItems, customerPrices, orders, products, quoteItems, quotes, salesOrderItems, salesOrders, suppliers } from "@/lib/db/schema";
import { parseDollars } from "@/lib/money";
import { MAX_IMPORT_ROWS, type ProductImportRow } from "@/lib/product-import";
import { FieldError, UserError } from "@/lib/planning";
import { saveProductPhotoByFileName } from "@/lib/goods-photos";
import { applyProductImport, type ProductImportResult } from "@/lib/product-import-apply";
import { readUpload } from "@/lib/proofs";
import { fillWaiting } from "@/lib/stock-allocation";
import { leaveOutDockets, settleWaitingDockets } from "@/lib/docket-stock";
import { type ShippedInvoiceIn, type ShippedPicks, type ShippedResult, takeOffShipped } from "@/lib/shipped-stock";
import { changeStock, setStock } from "@/lib/stock-ledger";
import { stocktake, type StocktakeLine, type StocktakeRow } from "@/lib/stocktake";
import { ensureCategories, resolveCategory } from "@/lib/category-store";
import { isUuid } from "@/lib/purchasing/common";

function revalidate() {
  revalidatePath("/admin/products");
  revalidatePath("/", "layout");
}

/**
 * One photo from a bulk upload. The file is named after the product: its code ("RB-BOWLPA16.jpg",
 * also the old EMERGE code, e.g. "RB-BAPAW1/2B") or its exact name. Replaces the current photo.
 */
export async function uploadProductPhoto(form: FormData) {
  return attempt<{ sku: string; name: string }>(async () => {
    await assertUser(STAFF);
    const fileName = String(form.get("fileName") ?? "").slice(0, 300);
    const image = await readUpload(form.get("photo"), "Photo");
    if (!fileName || !image) throw new UserError("No photo.");
    const p = await saveProductPhotoByFileName(await getDb(), fileName, image);
    if (!p) throw new UserError("No product has this code or name.");
    revalidate();
    return { data: { sku: p.sku, name: p.name } };
  });
}

const CARTON_UNIT = /^(carton|ctn)s?$/i;

export async function saveProduct(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const db = await getDb();
    const get = (k: string) => String(form.get(k) ?? "").trim();
    const id = get("id") || null;
    const sku = get("sku").toUpperCase();
    const name = get("name");
    const priceCents = parseDollars(get("price"));
    if (!sku || !/^[A-Z0-9._-]+$/.test(sku)) throw new FieldError("SKU is required (letters, numbers, - . _ only).", "sku");
    if (!name) throw new FieldError("Name is required.", "name");
    if (priceCents === null && get("price") !== "") throw new FieldError("Enter a price ex GST, e.g. 24.50.", "price");
    let costCents = get("cost") === "" ? null : parseDollars(get("cost"));
    if (get("cost") !== "" && costCents === null) throw new FieldError("Enter the cost ex GST, e.g. 18.20, or leave it empty.", "cost");
    // A whole carton's price and cost: empty = a pack's × the packs in it.
    let cartonPriceCents = get("cartonPrice") === "" ? null : parseDollars(get("cartonPrice"));
    if (get("cartonPrice") !== "" && !cartonPriceCents) throw new FieldError("Enter the carton price ex GST, e.g. 98.00, or leave it empty.", "cartonPrice");
    let cartonCostCents = get("cartonCost") === "" ? null : parseDollars(get("cartonCost"));
    if (get("cartonCost") !== "" && !cartonCostCents) throw new FieldError("Enter the carton cost ex GST, e.g. 74.00, or leave it empty.", "cartonCost");
    if (priceCents === null && !cartonPriceCents) throw new FieldError("Enter a unit price, or leave it empty and enter a carton price to sell only by the whole carton.", "price");
    // No unit price, only a carton's: sold by the whole carton only (unit "carton", priced per carton).
    const cartonOnly = priceCents === null;
    const unit = cartonOnly ? "carton" : get("unit") || "carton";
    const byCarton = CARTON_UNIT.test(unit);
    const per = perCarton(get("packSize"));
    if (!cartonOnly && (cartonPriceCents || cartonCostCents)) {
      if (byCarton) {
        // Sold by the carton: its unit price is the carton's. The same figures again add nothing;
        // different ones mean single packs are meant to be sold too, which needs a pack unit.
        if ((cartonPriceCents !== null && cartonPriceCents !== priceCents) || (cartonCostCents !== null && costCents !== null && cartonCostCents !== costCents))
          throw new FieldError(
            "This product is sold by the carton, so its unit price is a carton's. To sell single packs too, change the unit to what one pack is (e.g. packet, roll). To sell only whole cartons, leave the unit price empty.",
            "unit",
          );
        costCents = costCents ?? cartonCostCents;
        cartonPriceCents = null;
        cartonCostCents = null;
      } else if (!per)
        // A carton price needs a carton to price: how many packs are in one.
        throw new FieldError("To give this product a carton price, enter how many are in a carton here, e.g. \"20 rolls / carton\".", "packSize");
    }
    const int = (k: string, min: number) => {
      const n = Math.round(Number(get(k) || min));
      if (!Number.isFinite(n) || n < min) throw new FieldError(`${k === "minQty" ? "Minimum order" : "Stock"} must be ${min} or more.`, k);
      return n;
    };
    const image = await readUpload(form.get("image"), "Image");
    const [before] = id ? await db.select({ unit: products.unit }).from(products).where(eq(products.id, id)).limit(1) : [];
    // Between packs and whole cartons: what's held in the old unit (customer prices, carts, open
    // orders and quotes) has to change with it. The form sends the stock already in the new unit.
    const wasCarton = !!before && CARTON_UNIT.test(before.unit);
    const toCartons = !!before && !wasCarton && byCarton;
    const toPacks = !!before && wasCarton && !byCarton;
    if (toCartons || toPacks) {
      if (!per) throw new FieldError("Set the pack size (e.g. \"20 rolls / carton\") so the stock can be turned between packs and cartons.", "packSize");
      const [{ n }] = await db
        .select({ n: sql<number>`count(distinct ${salesOrders.id})::int` })
        .from(salesOrderItems)
        .innerJoin(salesOrders, eq(salesOrders.id, salesOrderItems.salesOrderId))
        .leftJoin(orders, eq(orders.id, salesOrders.deliveryOrderId))
        .where(and(eq(salesOrderItems.productId, id!), inArray(salesOrders.status, ["pending", "confirmed", "back_order"]), sql`coalesce(${orders.status}, '') <> 'delivered'`));
      if (n > 0) throw new FieldError(`This product is on ${n} order${n === 1 ? "" : "s"} not yet delivered, counted in ${before!.unit}. Change how it's sold once they're delivered.`, "unit");
      const [{ q }] = await db
        .select({ q: sql<number>`count(distinct ${quotes.id})::int` })
        .from(quoteItems)
        .innerJoin(quotes, eq(quotes.id, quoteItems.quoteId))
        .where(and(eq(quoteItems.productId, id!), inArray(quotes.status, ["draft", "sent"])));
      if (q > 0) throw new FieldError(`This product is on ${q} open quote${q === 1 ? "" : "s"}, counted in ${before!.unit}. Change how it's sold once they're accepted or declined.`, "unit");
    }
    const category = (await resolveCategory(db, get("category"))) || "Other";
    const supplierId = get("supplierId") || null;
    if (supplierId) {
      const [s] = isUuid(supplierId) ? await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1) : [];
      if (!s) throw new FieldError("Supplier not found.", "supplierId");
    }
    const values = {
      sku,
      name,
      // Sold by the carton only: the carton's price and cost are the product's.
      priceCents: cartonOnly ? cartonPriceCents! : priceCents!,
      costCents: cartonOnly ? (cartonCostCents ?? (costCents !== null && per && (toCartons || !id) ? costCents * per : costCents)) : costCents,
      cartonPriceCents: cartonOnly ? null : cartonPriceCents,
      cartonCostCents: cartonOnly ? null : cartonCostCents,
      barcode: get("barcode") || null,
      category,
      supplierId,
      description: get("description"),
      packSize: get("packSize"),
      unit,
      minQty: toCartons ? 1 : int("minQty", 1),
      stock: int("stock", 0),
      gst: form.get("gst") === "on",
      featured: form.get("featured") === "on",
      active: form.get("active") === "on",
      updatedAt: new Date(),
      ...(image ? { image: image.data, imageMime: image.mime, imageAt: new Date() } : {}),
      ...(form.get("removeImage") === "on" && !image ? { image: null, imageMime: null, imageAt: new Date() } : {}),
    };
    const [clash] = await db.select({ id: products.id }).from(products).where(eq(products.sku, sku)).limit(1);
    if (clash && clash.id !== id) throw new FieldError("Another product already uses that SKU.", "sku");
    // A new product's stock is its opening balance in the ledger; on an existing one, a different
    // figure is a stock count, recorded as the difference.
    // A category typed in that isn't in the list yet joins it (Products → Categories).
    await ensureCategories(db, [category]);
    const { stock, ...rest } = values;
    const productId = await db.transaction(async (t) => {
      const tx = t as unknown as DB;
      if (!id) return (await tx.insert(products).values(values).returning({ id: products.id }))[0].id;
      const [row] = await tx.update(products).set(rest).where(eq(products.id, id)).returning({ id: products.id });
      if (!row) return undefined;
      // Stock not changed in the form: leave it. The figure the form opened with may be old by now
      // (orders placed since then took from it), and writing it back would undo those.
      const untouched = !toCartons && !toPacks && form.get("stockWas") !== null && int("stockWas", 0) === stock;
      if (!untouched) await setStock(tx, row.id, stock, {
        type: "count",
        note: toCartons ? `Sold by the carton from now (was counted in ${before!.unit})` : toPacks ? `Counted in ${unit} from now (was cartons)` : "Stock count on the product page",
        by: user.id,
      });
      if (toCartons) {
        // Customers' own prices were a pack's: now a carton's.
        await tx.update(customerPrices).set({ priceCents: sql`${customerPrices.priceCents} * ${per!}` }).where(eq(customerPrices.productId, row.id));
        // Carts: packs into cartons (rounded up), then lines already in cartons simply stop being "by the carton".
        await tx
          .update(cartItems)
          .set({ qty: sql`ceil(${cartItems.qty}::numeric / ${per!})::int` })
          .where(and(eq(cartItems.productId, row.id), eq(cartItems.byCarton, false)));
        await tx.update(cartItems).set({ byCarton: false }).where(and(eq(cartItems.productId, row.id), eq(cartItems.byCarton, true)));
      }
      if (toPacks) {
        // Customers' own prices were a carton's: now a pack's. Carts keep their cartons, now ordered "by the carton".
        await tx.update(customerPrices).set({ priceCents: sql`round(${customerPrices.priceCents}::numeric / ${per!})::int` }).where(eq(customerPrices.productId, row.id));
        await tx.update(cartItems).set({ byCarton: true }).where(eq(cartItems.productId, row.id));
      }
      return row.id;
    });
    // A higher stock count may be goods that waiting customers are owed.
    if (productId) await fillWaiting(db, [productId]);
    revalidate();
    if (toCartons) return { message: `Sold by the whole carton now: ${stock} cartons in stock` };
    if (toPacks) return { message: `Sold by the ${unit} now: ${stock} ${unit} in stock` };
    return { message: id ? "Product saved" : "Product added" };
  });
}

/** Goods received (+) or written off / counted short (−). */
export async function adjustStock(productId: string, delta: number, reason?: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (!Number.isInteger(delta) || delta === 0) throw new UserError("Enter a whole number.");
    const db = await getDb();
    const note = String(reason ?? "").trim().slice(0, 300) || (delta > 0 ? "Added by hand" : "Taken off by hand");
    const { p, filled } = await db.transaction(async (tx) => {
      const p = await changeStock(tx as unknown as DB, productId, delta, { type: "adjustment", note, by: user.id }, { floorZero: true });
      if (!p) throw new UserError("Product not found.");
      // Goods received go to customers waiting for them first.
      const filled = delta > 0 ? await fillWaiting(tx as unknown as DB, [productId]) : [];
      const [{ stock }] = await tx.select({ stock: products.stock }).from(products).where(eq(products.id, productId));
      return { p: { ...p, stock }, filled };
    });
    revalidate();
    revalidatePath("/admin/sales");
    const toWaiting = filled.reduce((t, f) => t + f.qty, 0);
    return { message: toWaiting ? `${p.name}: ${toWaiting} to waiting orders, ${p.stock} in stock` : `${p.name}: ${p.stock} in stock` };
  });
}

/**
 * A stocktake: SKU and what was counted on the shelf ("20ctn+7pk"). Without `apply` it only shows
 * what would change; with it, stock is set to the count less goods already sold but not delivered.
 */
export async function runStocktake(lines: StocktakeLine[], apply: boolean) {
  return attempt<{ rows: StocktakeRow[]; changed: number }>(async () => {
    const user = await assertUser(STAFF);
    if (!Array.isArray(lines) || !lines.length) throw new UserError("Add at least one line: SKU and count.");
    if (lines.length > MAX_IMPORT_ROWS) throw new UserError(`Count at most ${MAX_IMPORT_ROWS} products at a time.`);
    const clean = lines.map((l) => ({ sku: String(l?.sku ?? "").trim().slice(0, 100), count: String(l?.count ?? "").trim().slice(0, 100) }));
    const r = await stocktake(await getDb(), clean, { apply: !!apply, by: user.id });
    if (apply && r.changed) {
      revalidate();
      revalidatePath("/admin/inventory");
      revalidatePath("/admin/sales");
    }
    return { data: r, message: apply ? `Stock updated for ${r.changed} products` : undefined };
  });
}

export async function setCustomerPrice(customerId: string, productId: string, price: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const db = await getDb();
    const cents = parseDollars(price);
    if (price.trim() === "") {
      await db.delete(customerPrices).where(sql`${customerPrices.customerId} = ${customerId} and ${customerPrices.productId} = ${productId}`);
    } else {
      if (cents === null) throw new UserError("Enter a price, e.g. 21.90.");
      await db
        .insert(customerPrices)
        .values({ customerId, productId, priceCents: cents })
        .onConflictDoUpdate({ target: [customerPrices.customerId, customerPrices.productId], set: { priceCents: cents } });
    }
    revalidatePath(`/admin/customers/${customerId}/prices`);
    return { message: price.trim() === "" ? "Back to list price" : "Price saved" };
  });
}

/**
 * Customer prices for many products at once: `percent` off each product's list price
 * (e.g. 10 = 10% off), or `null` to put them back on the list price.
 */
export async function setCustomerDiscount(customerId: string, productIds: string[], percent: number | null) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!Array.isArray(productIds) || !productIds.length) throw new UserError("Select at least one product.");
    const db = await getDb();
    const ids = productIds.slice(0, 2000);
    if (percent === null) {
      await db.delete(customerPrices).where(and(eq(customerPrices.customerId, customerId), inArray(customerPrices.productId, ids)));
      revalidatePath(`/admin/customers/${customerId}/prices`);
      revalidatePath("/", "layout");
      return { message: `${ids.length} products back to list price` };
    }
    const pct = Number(percent);
    if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) throw new UserError("Enter a discount between 0 and 100, e.g. 10 for 10% off.");
    const list = await db.select({ id: products.id, priceCents: products.priceCents }).from(products).where(inArray(products.id, ids));
    if (!list.length) throw new UserError("Product not found.");
    await db
      .insert(customerPrices)
      .values(list.map((p) => ({ customerId, productId: p.id, priceCents: Math.max(1, Math.round(p.priceCents * (1 - pct / 100))) })))
      .onConflictDoUpdate({ target: [customerPrices.customerId, customerPrices.productId], set: { priceCents: sql`excluded.price_cents` } });
    revalidatePath(`/admin/customers/${customerId}/prices`);
    revalidatePath("/", "layout");
    return { message: `${pct}% off ${list.length} products` };
  });
}

export type { ProductImportResult } from "@/lib/product-import-apply";

/**
 * Creates new products and updates existing ones, matched by SKU. Empty cells leave the current
 * value alone, so a file with only SKU + price just updates prices. Every row is checked again
 * here; nothing is saved if any row has a problem.
 */
export async function importProducts(rows: ProductImportRow[], opts: { pricesIncGst: boolean; gstColumnHeader?: string }) {
  return attempt<ProductImportResult>(async () => {
    const user = await assertUser(STAFF);
    if (!Array.isArray(rows) || !rows.length) throw new UserError("The file has no rows.");
    if (rows.length > MAX_IMPORT_ROWS) throw new UserError(`Import at most ${MAX_IMPORT_ROWS} products at a time.`);

    const result = await applyProductImport(await getDb(), rows, opts, user.id);
    if (!result.errors.length) revalidate();
    return { data: result };
  });
}

/** Admin only. Past orders keep the product's name and SKU; it leaves carts and price lists. */
export async function deleteProduct(id: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (user.role !== "admin") throw new UserError("Only an admin can delete products.");
    const db = await getDb();
    const [p] = await db.delete(products).where(eq(products.id, id)).returning({ name: products.name });
    if (!p) throw new UserError("Product not found.");
    revalidate();
    return { message: `${p.name} deleted` };
  });
}

export type ProductBulkOp =
  | { kind: "active"; value: boolean }
  | { kind: "featured"; value: boolean }
  | { kind: "category"; value: string }
  | { kind: "price"; percent: number }
  | { kind: "delete" };

/** One change applied to many products at once. Price changes round to the cent and never go below 1c. */
export async function bulkProducts(ids: string[], op: ProductBulkOp) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (!Array.isArray(ids) || !ids.length) throw new UserError("Select at least one product.");
    if (ids.length > 2000) throw new UserError("Select at most 2000 products at a time.");
    const db = await getDb();
    const where = inArray(products.id, ids);
    const now = new Date();
    let n: number;
    switch (op.kind) {
      case "active":
      case "featured":
        n = (await db.update(products).set({ [op.kind]: op.value, updatedAt: now }).where(where).returning({ id: products.id })).length;
        break;
      case "category": {
        const category = await resolveCategory(db, op.value);
        if (!category) throw new UserError("Choose a category.");
        await ensureCategories(db, [category]);
        n = (await db.update(products).set({ category, updatedAt: now }).where(where).returning({ id: products.id })).length;
        break;
      }
      case "price": {
        const pct = Number(op.percent);
        if (!Number.isFinite(pct) || pct === 0 || pct <= -100 || pct > 500) throw new UserError("Enter a percentage between -99 and 500, e.g. 5 or -10.");
        n = (
          await db
            .update(products)
            .set({ priceCents: sql`greatest(1, round(${products.priceCents} * ${1 + pct / 100}))::int`, updatedAt: now })
            .where(where)
            .returning({ id: products.id })
        ).length;
        break;
      }
      case "delete":
        if (user.role !== "admin") throw new UserError("Only an admin can delete products.");
        n = (await db.delete(products).where(where).returning({ id: products.id })).length;
        break;
      default:
        throw new UserError("Unknown change.");
    }
    revalidate();
    return { message: op.kind === "delete" ? `Deleted ${n} products` : `${n} products updated` };
  });
}

const MAX_SHIPPED_INVOICES = 500;
const MAX_SHIPPED_LINES = 200;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

/**
 * Takes the goods on invoices printed by the old system off stock. Without `apply` it only shows
 * what would come off; with it, every invoice not taken off before comes off, once.
 */
export async function runShippedInvoices(invoices: ShippedInvoiceIn[], picks: ShippedPicks, apply: boolean) {
  return attempt<ShippedResult>(async () => {
    const user = await assertUser(STAFF);
    if (!Array.isArray(invoices) || !invoices.length) throw new UserError("Add at least one invoice.");
    if (invoices.length > MAX_SHIPPED_INVOICES) throw new UserError(`Take off at most ${MAX_SHIPPED_INVOICES} invoices at a time.`);
    const clean: ShippedInvoiceIn[] = invoices.map((inv) => {
      const number = str(inv?.number, 40).toUpperCase();
      if (!number) throw new UserError("Every invoice needs its number.");
      const goods = Array.isArray(inv?.goods) ? inv.goods.slice(0, MAX_SHIPPED_LINES) : [];
      return {
        number,
        customer: str(inv?.customer, 200) || null,
        goods: goods.map((g) => ({ name: str(g?.name, 300), qty: num(g?.qty), unit: str(g?.unit, 30) || null, per: num(g?.per) })),
      };
    });
    const cleanPicks: ShippedPicks = {};
    for (const [k, v] of Object.entries(picks && typeof picks === "object" ? picks : {}).slice(0, 5000)) cleanPicks[str(k, 80)] = typeof v === "string" ? v.slice(0, 40) : null;
    const db = await getDb();
    const r = await takeOffShipped(db, clean, cleanPicks, { apply: !!apply, by: user.id });
    if (apply) {
      // Driver invoice photos for these invoices no longer wait for the office.
      await settleWaitingDockets(db);
      revalidate();
      revalidatePath("/admin/inventory");
      revalidatePath("/admin/inventory/shipped");
      revalidatePath("/admin");
    }
    return { data: r, message: apply ? `Stock taken off for ${r.applied} invoices` : undefined };
  });
}

/** Driver invoices the office won't take off stock (nothing on them to take off, or counted already). */
export async function leaveOutDriverInvoices(docketIds: string[]) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!Array.isArray(docketIds) || !docketIds.length) throw new UserError("Choose the invoices to leave out.");
    const n = await leaveOutDockets(await getDb(), docketIds.slice(0, 500).map(String));
    revalidatePath("/admin/inventory/shipped");
    revalidatePath("/admin");
    return { message: `${n} left out` };
  });
}
