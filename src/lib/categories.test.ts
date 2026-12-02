import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { CATEGORIES, categoryHref, categorySlug } from "@/app/(site)/content";
import { canonicalCategory, STANDARD_CATEGORIES } from "./categories";

describe("product categories", () => {
  it("match the website's menu", () => {
    expect(CATEGORIES.map((c) => c.title)).toEqual([...STANDARD_CATEGORIES]);
  });

  it("save a standard range typed in Chinese or other capitals by its standard name", () => {
    expect(canonicalCategory("外卖餐盒")).toBe("Takeaway containers");
    expect(canonicalCategory(" 杯子与杯盖 ")).toBe("Cups & lids");
    expect(canonicalCategory("takeaway  Containers")).toBe("Takeaway containers");
    expect(canonicalCategory("Seasonal  specials ")).toBe("Seasonal specials");
  });

  it("give a category named in Chinese an address", () => {
    expect(categorySlug("Takeaway containers")).toBe("takeaway-containers");
    expect(categorySlug("Cups & lids")).toBe("cups-and-lids");
    expect(categorySlug("节日 特供")).toBe("节日-特供");
    expect(categoryHref("节日特供")).not.toBe("/categories/");
  });

  it("move products already filed under a Chinese name (migration 0056)", async () => {
    const db = new PGlite();
    await db.exec(`create table products (id serial primary key, category text not null, updated_at timestamptz not null default now())`);
    await db.exec(`insert into products (category) values ('外卖餐盒'), (' 冷冻食品 '), ('Takeaway containers'), ('Other')`);
    for (const statement of readFileSync("drizzle/0056_merge_chinese_categories.sql", "utf8").split("--> statement-breakpoint")) await db.exec(statement);
    const { rows } = await db.query<{ category: string }>(`select category from products order by id`);
    expect(rows.map((r) => r.category)).toEqual(["Takeaway containers", "Frozen food", "Takeaway containers", "Other"]);
    await db.close();
  });
});
