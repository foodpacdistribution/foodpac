import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { DB } from "./db";
import { categories, products } from "./db/schema";
import { canonicalCategory } from "./categories";
import { UserError } from "./planning";

/** A category with how many of its products are on sale (`n`) and how many it has at all (`total`). */
export type ShopCategory = {
  /** Null for a category a product uses that isn't in the list yet (it's added on the next save). */
  id: string | null;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  sortOrder: number;
  showInMenu: boolean;
  n: number;
  total: number;
};

/** Every category in menu order, with its product counts; ones only products use come last, A–Z. */
export async function listShopCategories(db: DB): Promise<ShopCategory[]> {
  const [rows, counts] = await Promise.all([
    db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.name)),
    db
      .select({ name: products.category, n: sql<number>`count(*) filter (where ${products.active})::int`, total: sql<number>`count(*)::int` })
      .from(products)
      .groupBy(products.category),
  ]);
  const by = new Map(counts.map((c) => [c.name, c]));
  const listed: ShopCategory[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    nameZh: r.nameZh,
    description: r.description,
    descriptionZh: r.descriptionZh,
    sortOrder: r.sortOrder,
    showInMenu: r.showInMenu,
    n: by.get(r.name)?.n ?? 0,
    total: by.get(r.name)?.total ?? 0,
  }));
  const known = new Set(rows.map((r) => r.name));
  const loose = counts
    .filter((c) => !known.has(c.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ id: null, name: c.name, nameZh: "", description: "", descriptionZh: "", sortOrder: Number.MAX_SAFE_INTEGER, showInMenu: true, n: c.n, total: c.total }));
  return [...listed, ...loose];
}

/** English → Chinese for the category names and descriptions given a Chinese version, for the 中文 site. */
export async function categoryZh(db: DB): Promise<Record<string, string>> {
  const rows = await db.select({ name: categories.name, nameZh: categories.nameZh, description: categories.description, descriptionZh: categories.descriptionZh }).from(categories);
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (r.nameZh) out[r.name] = r.nameZh;
    if (r.description && r.descriptionZh) out[r.description] = r.descriptionZh;
  }
  return out;
}

const squash = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The category a typed name means: one in the list by its English or Chinese name (any capitals),
 * else the name as typed (trimmed), which becomes a new category when the product is saved.
 */
export async function resolveCategory(db: DB, raw: string) {
  const typed = canonicalCategory(raw).slice(0, 80);
  if (!typed) return "";
  const key = squash(typed);
  const rows = await db.select({ name: categories.name, nameZh: categories.nameZh }).from(categories);
  return rows.find((r) => squash(r.name) === key || (r.nameZh && squash(r.nameZh) === key))?.name ?? typed;
}

/** Adds any of these categories that aren't in the list yet, at the end of the menu. */
export async function ensureCategories(db: DB, names: Iterable<string>) {
  const wanted = [...new Set([...names].map((n) => n.trim()).filter(Boolean))];
  if (!wanted.length) return;
  const have = new Set((await db.select({ name: categories.name }).from(categories)).map((r) => r.name));
  const missing = wanted.filter((n) => !have.has(n));
  if (!missing.length) return;
  const [{ next }] = await db.select({ next: sql<number>`coalesce(max(${categories.sortOrder}), -1)::int + 1` }).from(categories);
  await db
    .insert(categories)
    .values(missing.map((name, i) => ({ name, sortOrder: next + i })))
    .onConflictDoNothing();
}

export type CategoryInput = { name: string; nameZh: string; description: string; descriptionZh: string; showInMenu: boolean };

/** Adds a category, or changes one; a new English name is carried over to its products. */
export async function saveCategory(db: DB, id: string | null, input: CategoryInput) {
  const name = input.name.trim().replace(/\s+/g, " ").slice(0, 80);
  if (!name) throw new UserError("Give the category a name.");
  const values = {
    name,
    nameZh: input.nameZh.trim().slice(0, 80),
    description: input.description.trim().slice(0, 400),
    descriptionZh: input.descriptionZh.trim().slice(0, 400),
    showInMenu: input.showInMenu,
    updatedAt: new Date(),
  };
  return db.transaction(async (tx) => {
    const [clash] = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(sql`lower(${categories.name}) = lower(${name})`, id ? ne(categories.id, id) : undefined));
    if (clash) throw new UserError(`There's already a category called “${name}”.`);
    if (!id) {
      const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${categories.sortOrder}), -1)::int + 1` }).from(categories);
      const [row] = await tx.insert(categories).values({ ...values, sortOrder: next }).returning({ id: categories.id });
      return { id: row.id, moved: 0 };
    }
    const [before] = await tx.select({ name: categories.name }).from(categories).where(eq(categories.id, id));
    if (!before) throw new UserError("That category no longer exists.");
    await tx.update(categories).set(values).where(eq(categories.id, id));
    const moved =
      before.name === name ? [] : await tx.update(products).set({ category: name, updatedAt: new Date() }).where(eq(products.category, before.name)).returning({ id: products.id });
    return { id, moved: moved.length };
  });
}

/** Moves a category one place up or down the menu. */
export async function moveCategory(db: DB, id: string, by: -1 | 1) {
  await db.transaction(async (tx) => {
    const rows = await tx.select({ id: categories.id }).from(categories).orderBy(asc(categories.sortOrder), asc(categories.name));
    const from = rows.findIndex((r) => r.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= rows.length) return;
    [rows[from], rows[to]] = [rows[to], rows[from]];
    // Renumbered every time, so the order stays 0, 1, 2…
    for (const [i, r] of rows.entries()) await tx.update(categories).set({ sortOrder: i }).where(eq(categories.id, r.id));
  });
}

/** Deletes a category; its products (shown or hidden) move to `moveTo` first. */
export async function deleteCategory(db: DB, id: string, moveTo: string | null) {
  return db.transaction(async (tx) => {
    const [cat] = await tx.select({ name: categories.name }).from(categories).where(eq(categories.id, id));
    if (!cat) throw new UserError("That category no longer exists.");
    const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(products).where(eq(products.category, cat.name));
    let moved = 0;
    if (total > 0) {
      if (!moveTo) throw new UserError(`“${cat.name}” has ${total} product${total === 1 ? "" : "s"}. Choose a category to move them to.`);
      const [target] = await tx.select({ name: categories.name }).from(categories).where(and(eq(categories.id, moveTo), ne(categories.id, id)));
      if (!target) throw new UserError("Choose another category to move its products to.");
      moved = (await tx.update(products).set({ category: target.name, updatedAt: new Date() }).where(eq(products.category, cat.name)).returning({ id: products.id })).length;
    }
    await tx.delete(categories).where(eq(categories.id, id));
    return { name: cat.name, moved };
  });
}
