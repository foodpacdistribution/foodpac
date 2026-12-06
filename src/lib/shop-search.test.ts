import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "./db";
import { schema } from "./db";
import { products, settings } from "./db/schema";
import { countCatalog, listCatalog } from "./shop";

vi.mock("next/server", () => ({ after: () => {} }));

// The shop's search: every word, any order, closest first (names from the live catalogue, Dec 2026).

let db: DB;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1 });
  await db.insert(products).values([
    { sku: "PB1050", name: "PAPER BOWL 1050ml (32oz) Bamboo Printed 竹纹纸碗", priceCents: 100, category: "Takeaway containers" },
    { sku: "FP650", name: "FORTUNE PAK rectangular food container 650ml", priceCents: 100, category: "Takeaway containers" },
    { sku: "PC50", name: "TOP CHOICE hinged lid portion cup-clear 50 ml (2oz) 带盖酱料杯", priceCents: 100, category: "Cups & lids" },
    { sku: "PACK1", name: "Cling wrap pack 30cm", priceCents: 100, category: "Bags & wraps" },
    { sku: "HL1216W", name: "PAC plastic hot lid white - 8/12/16 oz 白色咖啡杯盖 90mm", priceCents: 100, category: "Cups & lids" },
  ]);
}, 30000);

const search = async (q: string) => (await listCatalog(db, null, { q, limit: 50 })).map((p) => p.sku);

describe("shop search", () => {
  it("needs every word, in any order", async () => {
    expect(await search("pac lid")).toEqual(["HL1216W"]);
    expect(await search("lid pac")).toEqual(["HL1216W"]);
    expect(await countCatalog(db, { q: "pac lid" })).toBe(1);
  });

  it("puts the closest first: a whole size or word before part of one", async () => {
    expect((await search("50ml"))[0]).toBe("PC50"); // written "50 ml"
    expect((await search("pac"))[0]).toBe("HL1216W");
  });
});
