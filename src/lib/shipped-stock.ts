import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import type { DB } from "./db";
import { invoiceNameMatches, products, shippedInvoices } from "./db/schema";
import { UserError } from "./planning";
import { withStockContext } from "./stock-ledger";
import { perCarton } from "./stock-units";

// Goods that went out on invoices printed by the old system, taken off stock here. The old system
// doesn't tell this one what it sold, so its invoices (as PDFs) are read and each line is matched
// to a product by name. An invoice is taken off once: its number is kept in shipped_invoices.

export type ShippedGoodsLine = { name: string; qty: number | null; unit: string | null; per: number | null };
export type ShippedInvoiceIn = { number: string; customer: string | null; goods: ShippedGoodsLine[] };
/** A line's product chosen by hand, by key "INV002267#0": a product id, or null to leave the line out. */
export type ShippedPicks = Record<string, string | null>;

type Candidate = { id: string; sku: string; name: string };
type CatalogProduct = Candidate & { unit: string; packSize: string; stock: number };

export type ShippedLine = ShippedGoodsLine & {
  key: string;
  product?: Candidate & { unit: string; perCarton: number | null };
  /** How the product was found: the same name, picked by hand, or as it was picked last time. */
  match?: "name" | "picked" | "remembered";
  /** A product with a very similar name: only used once someone confirms it (by picking it). */
  suggestion?: Candidate;
  /** Products with names most like this line's, for picking by hand. */
  candidates: Candidate[];
  /** What comes off stock, in the unit the product is sold by. */
  units?: number;
  /** Left out on purpose. */
  skipped?: boolean;
  error?: string;
};

export type ShippedInvoiceRow = {
  number: string;
  customer: string | null;
  /** Taken off before (or listed twice): nothing of it comes off again. */
  done?: "before" | "twice";
  lines: ShippedLine[];
};

export type ShippedProductRow = Candidate & { unit: string; perCarton: number | null; oldStock: number; takeOff: number; newStock: number; short: boolean; invoices: number };

export type ShippedResult = {
  invoices: ShippedInvoiceRow[];
  products: ShippedProductRow[];
  /** Lines still needing a product (or to be left out) before anything can be saved. */
  unresolved: number;
  /** Invoices that would be (or were) taken off. */
  applied: number;
};

/** Letters and digits only, so wrapping, spacing and punctuation don't matter. */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9一-鿿]+/g, "");

/** A similar name is suggested when it's this alike, and clearly more alike than the next best. */
const SIMILAR = 0.9;
const MARGIN = 0.05;

/** Letter pairs of a name, counted (as nameLikeness in invoice-text does). */
function pairs(s: string) {
  const t = norm(s);
  const out = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1);
  return { out, n: Math.max(0, t.length - 1) };
}

function likeness(x: ReturnType<typeof pairs>, y: ReturnType<typeof pairs>) {
  if (!x.n || !y.n) return 0;
  let same = 0;
  for (const [k, v] of x.out) same += Math.min(v, y.out.get(k) ?? 0);
  return (2 * same) / (x.n + y.n);
}

type Match = { product?: CatalogProduct; suggestion?: Candidate; candidates: Candidate[]; error?: string };

/**
 * Finds the product an invoice line is for: the one with the same name. A very similar name is
 * only suggested, never taken: "YS clam 2H" and "YS clam 3H" are one letter apart, and so are
 * gloves in M and L, so a person confirms it.
 */
export function productMatcher(catalog: CatalogProduct[]): (name: string) => Match {
  const indexed = catalog.map((p) => ({ p, pairs: pairs(p.name) }));
  const byName = new Map<string, CatalogProduct[]>();
  for (const p of catalog) byName.set(norm(p.name), [...(byName.get(norm(p.name)) ?? []), p]);
  const cache = new Map<string, Match>();
  const brief = (p: CatalogProduct): Candidate => ({ id: p.id, sku: p.sku, name: p.name });
  return (name) => {
    const key = norm(name);
    const hit = cache.get(key);
    if (hit) return hit;
    const own = pairs(name);
    const scored = indexed
      .map(({ p, pairs: q }) => ({ p, score: likeness(own, q) }))
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    const candidates = scored.map(({ p }) => brief(p));
    const same = byName.get(key) ?? [];
    const [best, next] = scored;
    const m: Match =
      same.length === 1
        ? { product: same[0], candidates }
        : same.length > 1
          ? { candidates: same.map(brief), error: "More than one product has this name: pick one" }
          : best && best.score >= SIMILAR && (!next || best.score - next.score >= MARGIN)
            ? { suggestion: brief(best.p), candidates, error: "Similar name, not the same: confirm it's the right product, or pick another" }
            : { candidates, error: "No product has this name: pick one" };
    cache.set(key, m);
    return m;
  };
}

const CARTON = /^(ctns?|cartons?|cs)$/i;

/**
 * An invoice line's quantity in the unit the product is sold by. Cartons become packs with the
 * carton size the invoice prints ("CTN [12.00]"), else the product's pack size.
 */
export function shippedUnits(line: Pick<ShippedGoodsLine, "qty" | "unit" | "per">, product: { unit: string; packSize: string }): { units: number } | { error: string } {
  if (line.qty === null || !(line.qty > 0)) return { error: "No quantity on this line" };
  const soldByCarton = /^(carton|ctn)s?$/i.test(product.unit.trim());
  const per = perCarton(product.packSize);
  let units: number;
  if (line.unit && CARTON.test(line.unit.trim())) {
    if (soldByCarton) units = line.qty;
    else {
      const size = line.per && line.per > 1 ? line.per : per;
      if (!size) return { error: "Set the product's pack size (how many in a carton) to take off cartons" };
      units = line.qty * size;
    }
  } else {
    // Packs, bottles, bags… are the product's own unit, unless it's only sold by the carton.
    if (soldByCarton && per) return { error: `Sold here by the carton, but the invoice has ${line.qty} ${line.unit ?? "units"}` };
    units = line.qty;
  }
  if (!Number.isInteger(units)) return { error: "Stock is counted in whole units" };
  return { units };
}

/**
 * Works out what comes off stock for these invoices. Without `apply` nothing is saved; with it,
 * every invoice not taken off before comes off in one go, each line in the stock ledger under its
 * invoice number. Refuses while a line still needs a product, so no invoice is half taken off.
 */
export async function takeOffShipped(db: DB, invoices: ShippedInvoiceIn[], picks: ShippedPicks, opts: { apply: boolean; by?: string | null }): Promise<ShippedResult> {
  const catalog: CatalogProduct[] = await db
    .select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, packSize: products.packSize, stock: products.stock })
    .from(products);
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const match = productMatcher(catalog);
  // Names matched by hand before (a product, or null: left out), so each is only picked once.
  const remembered = new Map((await db.select().from(invoiceNameMatches)).map((r) => [r.nameKey, r.productId]));

  const numbers = [...new Set(invoices.map((i) => i.number))];
  const before = new Set(
    numbers.length ? (await db.select({ n: shippedInvoices.invoiceNumber }).from(shippedInvoices).where(inArray(shippedInvoices.invoiceNumber, numbers))).map((r) => r.n) : [],
  );

  const seen = new Set<string>();
  const rows: ShippedInvoiceRow[] = invoices.map((inv) => {
    const done = before.has(inv.number) ? ("before" as const) : seen.has(inv.number) ? ("twice" as const) : undefined;
    seen.add(inv.number);
    const lines = inv.goods.map((g, i): ShippedLine => {
      const key = `${inv.number}#${i}`;
      const base = { ...g, key, candidates: [] as Candidate[] };
      const found = match(g.name);
      base.candidates = found.candidates;
      let product: CatalogProduct | undefined = found.product;
      let how: ShippedLine["match"] = product ? "name" : undefined;
      const addCandidate = (p: CatalogProduct) => {
        if (!base.candidates.some((c) => c.id === p.id)) base.candidates = [{ id: p.id, sku: p.sku, name: p.name }, ...base.candidates];
      };
      if (key in picks) {
        const id = picks[key];
        if (id === null) return { ...base, skipped: true };
        product = byId.get(id);
        if (!product) return { ...base, error: "That product no longer exists: pick another" };
        how = "picked";
        addCandidate(product);
      } else if (!product && remembered.has(norm(g.name))) {
        // Matched by hand on an earlier invoice: the same again (still shown, so it can be changed).
        const id = remembered.get(norm(g.name));
        if (id === null) return { ...base, skipped: true, match: "remembered" };
        product = byId.get(id!);
        if (product) {
          how = "remembered";
          addCandidate(product);
        }
      }
      if (!product) return { ...base, suggestion: found.suggestion, error: found.error };
      const shown = { id: product.id, sku: product.sku, name: product.name, unit: product.unit, perCarton: perCarton(product.packSize) };
      const u = shippedUnits(g, product);
      if ("error" in u) return { ...base, product: shown, match: how, error: u.error };
      return { ...base, product: shown, match: how, units: u.units };
    });
    return { number: inv.number, customer: inv.customer, done, lines };
  });

  const live = rows.filter((r) => !r.done);
  const unresolved = live.reduce((n, r) => n + r.lines.filter((l) => l.error).length, 0);

  // Per product, over all invoices: what comes off and what's left.
  const totals = new Map<string, { takeOff: number; invoices: Set<string> }>();
  for (const r of live)
    for (const l of r.lines)
      if (l.units && l.product) {
        const t = totals.get(l.product.id) ?? { takeOff: 0, invoices: new Set<string>() };
        t.takeOff += l.units;
        t.invoices.add(r.number);
        totals.set(l.product.id, t);
      }
  const productRows: ShippedProductRow[] = [...totals]
    .map(([id, t]) => {
      const p = byId.get(id)!;
      return {
        id,
        sku: p.sku,
        name: p.name,
        unit: p.unit,
        perCarton: perCarton(p.packSize),
        oldStock: p.stock,
        takeOff: t.takeOff,
        newStock: Math.max(0, p.stock - t.takeOff),
        short: t.takeOff > p.stock,
        invoices: t.invoices.size,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  if (opts.apply) {
    if (unresolved) throw new UserError(`${unresolved} lines still need a product. Pick one or leave the line out.`);
    await db.transaction(async (t) => {
      const tx = t as unknown as DB;
      // What was picked by hand is remembered for the next invoices with the same names.
      const picked = new Map<string, string | null>();
      for (const r of live) for (const l of r.lines) if (l.key in picks && (l.skipped || l.match === "picked")) picked.set(norm(l.name), l.skipped ? null : l.product!.id);
      for (const [nameKey, productId] of picked)
        await tx
          .insert(invoiceNameMatches)
          .values({ nameKey, productId, updatedBy: opts.by ?? null })
          .onConflictDoUpdate({ target: invoiceNameMatches.nameKey, set: { productId, updatedBy: opts.by ?? null, updatedAt: new Date() } });
      for (const r of live) {
        // Claiming the number first: another person saving the same invoice at the same time gets nothing.
        const lines = r.lines.filter((l) => l.units && l.product);
        const [claimed] = await tx
          .insert(shippedInvoices)
          .values({ invoiceNumber: r.number, customerName: r.customer, lines: lines.length, createdBy: opts.by ?? null })
          .onConflictDoNothing()
          .returning({ id: shippedInvoices.id });
        if (!claimed) {
          r.done = "before";
          continue;
        }
        const perProduct = new Map<string, number>();
        for (const l of lines) perProduct.set(l.product!.id, (perProduct.get(l.product!.id) ?? 0) + l.units!);
        const note = r.customer ? `Shipped · ${r.customer}` : "Shipped";
        await withStockContext(tx, { type: "shipped", refType: "invoice", refNumber: r.number, note, by: opts.by ?? null }, async (s) => {
          for (const [id, n] of perProduct) await s.update(products).set({ stock: sql`greatest(0, ${products.stock} - ${n})`, updatedAt: new Date() }).where(eq(products.id, id));
        });
      }
    });
  }

  return { invoices: rows, products: productRows, unresolved, applied: rows.filter((r) => !r.done).length };
}
