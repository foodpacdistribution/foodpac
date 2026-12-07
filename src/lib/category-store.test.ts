import { PGlite } from "@electric-sql/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { type DB, schema } from "./db";
import { categories, products } from "./db/schema";
import { STANDARD_CATEGORIES } from "./categories";
import { categoryZh, deleteCategory, ensureCategories, listShopCategories, moveCategory, resolveCategory, saveCategory } from "./category-store";

let db: DB;
const product = (sku: string, category: string, active = true) => db.insert(products).values({ sku, name: sku, category, priceCents: 100, active });
const categoryOf = async (sku: string) => (await db.select({ c: products.category }).from(products).where(eq(products.sku, sku)))[0].c;
const idOf = async (name: string) => (await db.select({ id: categories.id }).from(categories).where(eq(categories.name, name)))[0].id;
const input = (name: string, more: Partial<Parameters<typeof saveCategory>[2]> = {}) => ({ name, nameZh: "", description: "", descriptionZh: "", showInMenu: true, ...more });

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
});

describe("categories", () => {
  it("start as the website's built-in ranges, in their menu order, in both languages", async () => {
    const list = await listShopCategories(db);
    expect(list.map((c) => c.name)).toEqual([...STANDARD_CATEGORIES]);
    expect(list[0]).toMatchObject({ nameZh: "外卖餐盒", showInMenu: true });
    expect(list.every((c) => c.description && c.descriptionZh)).toBe(true);
    expect((await categoryZh(db))["Cups & lids"]).toBe("杯子与杯盖");
  });

  it("count products on sale and all products, and list categories only products use last", async () => {
    await product("A1", "Cups & lids");
    await product("A2", "Cups & lids", false);
    await product("A3", "Loose range");
    const list = await listShopCategories(db);
    expect(list.find((c) => c.name === "Cups & lids")).toMatchObject({ n: 1, total: 2 });
    expect(list.at(-1)).toMatchObject({ id: null, name: "Loose range", n: 1, total: 1 });
  });

  it("find a typed category by its English or Chinese name, in any capitals", async () => {
    expect(await resolveCategory(db, " cups  & LIDS ")).toBe("Cups & lids");
    expect(await resolveCategory(db, "冷冻食品")).toBe("Frozen food");
    expect(await resolveCategory(db, "Bubble tea")).toBe("Bubble tea");
  });

  it("add new ones to the end of the menu, once", async () => {
    await ensureCategories(db, ["Bubble tea", "Frozen food", "Bubble tea", " "]);
    const names = (await listShopCategories(db)).filter((c) => c.id).map((c) => c.name);
    expect(names.at(-1)).toBe("Bubble tea");
    expect(names.filter((n) => n === "Bubble tea")).toHaveLength(1);
  });

  it("rename a category on all its products, shown or hidden, and refuse a name already used", async () => {
    const id = await idOf("Cups & lids");
    const r = await saveCategory(db, id, input("Cups, lids & straws", { nameZh: "杯子、杯盖与吸管" }));
    expect(r.moved).toBe(2);
    expect(await categoryOf("A1")).toBe("Cups, lids & straws");
    expect(await categoryOf("A2")).toBe("Cups, lids & straws");
    expect((await categoryZh(db))["Cups, lids & straws"]).toBe("杯子、杯盖与吸管");
    await expect(saveCategory(db, id, input("frozen FOOD"))).rejects.toThrow("already a category");
    await expect(saveCategory(db, null, input("  "))).rejects.toThrow("Give the category a name");
  });

  it("move up and down the menu", async () => {
    const id = await idOf("Frozen food");
    await moveCategory(db, id, -1);
    const order = (await db.select({ name: categories.name }).from(categories).orderBy(asc(categories.sortOrder))).map((r) => r.name);
    expect(order.indexOf("Frozen food")).toBe(order.indexOf("Pantry & dry goods") - 1);
  });

  it("delete an empty category, and one with products only once they've a place to go", async () => {
    await deleteCategory(db, await idOf("Bubble tea"), null);
    expect((await listShopCategories(db)).some((c) => c.name === "Bubble tea")).toBe(false);
    const cups = await idOf("Cups, lids & straws");
    await expect(deleteCategory(db, cups, null)).rejects.toThrow("Choose a category to move them to");
    await expect(deleteCategory(db, cups, cups)).rejects.toThrow("Choose another category");
    const r = await deleteCategory(db, cups, await idOf("Bags & wraps"));
    expect(r.moved).toBe(2);
    expect(await categoryOf("A2")).toBe("Bags & wraps");
  });
});
