import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { products, suppliers } from "./db/schema";

const state = { db: null as unknown as DB };
vi.mock("./db", async (orig) => ({ ...(await orig<typeof import("./db")>()), getDb: async () => state.db }));
vi.mock("./auth/dal", async (orig) => ({ ...(await orig<typeof import("./auth/dal")>()), assertUser: async () => ({ id: null, role: "admin" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const { saveProduct } = await import("@/app/actions/products");

const save = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ sku: "CUP", name: "Cup", price: "10.00", unit: "carton", stock: "0", active: "on", ...fields })) f.set(k, v);
  return saveProduct(undefined, f);
};
const cup = async () => (await state.db.select().from(products).where(eq(products.sku, "CUP")))[0];
let acme = "";
let other = "";

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  state.db = lite as unknown as DB;
  [acme, other] = (await state.db.insert(suppliers).values([{ name: "Acme Packaging" }, { name: "Other Co" }]).returning()).map((s) => s.id);
}, 30000);

describe("a product's supplier", () => {
  it("is saved with the product, changed and cleared", async () => {
    expect(await save({ supplierId: acme })).toMatchObject({ ok: true });
    const { id } = await cup();
    expect((await cup()).supplierId).toBe(acme);
    expect(await save({ id, supplierId: other })).toMatchObject({ ok: true });
    expect((await cup()).supplierId).toBe(other);
    expect(await save({ id, supplierId: "" })).toMatchObject({ ok: true });
    expect((await cup()).supplierId).toBeNull();
  });

  it("must be one of ours", async () => {
    const { id } = await cup();
    for (const supplierId of ["nonsense", "00000000-0000-4000-8000-000000000000"])
      expect(await save({ id, supplierId })).toMatchObject({ ok: false, field: "supplierId", error: "Supplier not found." });
  });

  it("is only cleared, not the product deleted, when the supplier goes", async () => {
    const { id } = await cup();
    await save({ id, supplierId: acme });
    await state.db.delete(suppliers).where(eq(suppliers.id, acme));
    expect((await cup()).supplierId).toBeNull();
  });
});
