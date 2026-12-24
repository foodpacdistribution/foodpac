import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import { type DB, schema } from "./db";
import { products } from "./db/schema";
import { posterPhotos } from "./shop";

let db: DB;
const photo = { image: new Uint8Array([1]), imageMime: "image/jpeg", priceCents: 100, category: "Cups & lids" };
const shown = async () => (await posterPhotos(db, ["Cups & lids"], 2)).map((p) => p.sku);

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(products).values(["A", "B", "C"].map((sku, i) => ({ ...photo, sku, name: sku, createdAt: new Date(2026, 0, i + 1) })));
}, 30000);

describe("home page photos", () => {
  it("stay the same when a product is edited, and put featured products first", async () => {
    expect(await shown()).toEqual(["A", "B"]);
    await db.update(products).set({ updatedAt: new Date(2030, 0, 1), stock: 5 }).where(eq(products.sku, "C"));
    expect(await shown()).toEqual(["A", "B"]);
    await db.update(products).set({ featured: true }).where(eq(products.sku, "C"));
    expect(await shown()).toEqual(["C", "A"]);
  });
});
