import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { beforeAll, describe, expect, it } from "vitest";
import { type DB, schema } from "./db";
import { products } from "./db/schema";
import { pickListPdf, type PickListOrder } from "./pick-list-pdf";

let db: DB;
let photoless: string;

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  // A photo a PDF can't hold: its line still has to print.
  [{ id: photoless }] = await db.insert(products).values({ sku: "S-000", name: "Cup", priceCents: 100, image: Buffer.from([1, 2, 3]), imageMime: "image/webp" }).returning({ id: products.id });
});

const order = (number: string, lines: number): PickListOrder => ({
  so: { number, deliveryDate: "2026-12-03", address: "1 Test St" } as PickListOrder["so"],
  customer: "寿司店",
  items: Array.from({ length: lines }, (_, i) => ({
    sku: `S-${String(i).padStart(3, "0")}`, name: `Cup ${i} 纸碗`, productId: i ? null : photoless, unit: "packet", qty: 8, unitPriceCents: 100, perCarton: i % 2 ? 8 : null, cartonPriceCents: i % 2 ? 700 : null, backorderQty: 0,
  })) as unknown as PickListOrder["items"],
});

async function pages(orders: PickListOrder[]) {
  const data = new Uint8Array(await new Response(await pickListPdf(db, orders, (t) => t)).arrayBuffer());
  const pdf = await getDocument({ data }).promise;
  const texts: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) texts.push((await (await pdf.getPage(n)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" "));
  return texts;
}

describe("pickListPdf", () => {
  it("starts each order on its own page, in the order given", async () => {
    const t = await pages([order("B", 2), order("A", 1)]);
    expect(t).toHaveLength(2);
    expect(t[0]).toContain("B · 寿司店");
    expect(t[0]).toContain("8 packet");
    expect(t[0]).toContain("1 carton");
    expect(t[1]).toContain("A · 寿司店");
  });
  it("carries a long order over, saying whose it is, with every line once", async () => {
    const t = await pages([order("LONG", 60), order("NEXT", 1)]);
    expect(t.length).toBeGreaterThan(3);
    for (const page of t.slice(0, -1)) expect(page).toContain("LONG · 寿司店");
    expect(t.at(-1)).toContain("NEXT");
    expect(t.slice(0, -1).join(" ").match(/Cup \d+ /g)).toHaveLength(60);
  });
  it("leaves the product codes off", async () => {
    expect((await pages([order("A", 3)])).join(" ")).not.toMatch(/S-\d{3}|SKU/);
  });
});
