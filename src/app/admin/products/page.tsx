import { asc, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { listShopCategories } from "@/lib/category-store";
import { productCosts } from "@/lib/costs";
import { getDb } from "@/lib/db";
import { products, suppliers } from "@/lib/db/schema";
import { productImageUrl } from "@/lib/product-image";
import { getSettings } from "@/lib/planning";
import { listWaiting } from "@/lib/stock-allocation";
import { todayIn } from "@/lib/time";
import { ProductsClient } from "./products-client";

export const metadata: Metadata = { title: "Products & Stock" };

export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string; category?: string }> }) {
  const me = await requireUser(STAFF);
  const db = await getDb();
  const rows = await db
    .select({
      id: products.id,
      sku: products.sku,
      barcode: products.barcode,
      name: products.name,
      category: products.category,
      supplierId: products.supplierId,
      description: products.description,
      packSize: products.packSize,
      unit: products.unit,
      priceCents: products.priceCents,
      costCents: products.costCents,
      cartonPriceCents: products.cartonPriceCents,
      cartonCostCents: products.cartonCostCents,
      gst: products.gst,
      minQty: products.minQty,
      stock: products.stock,
      featured: products.featured,
      active: products.active,
      hasImage: sql<boolean>`${products.image} is not null`,
      imageAt: products.imageAt,
    })
    .from(products)
    .orderBy(asc(products.category), asc(products.name));
  // Who is waiting for each product, oldest order first. What each costs us, for its margin.
  const [waiting, costs, cats, supplierRows] = await Promise.all([
    listWaiting(db),
    productCosts(db, todayIn((await getSettings(db)).timezone)),
    listShopCategories(db),
    db.select({ id: suppliers.id, name: suppliers.name, active: suppliers.active }).from(suppliers).orderBy(asc(suppliers.name)),
  ]);
  // In menu order (Products → Categories), then any only products use.
  const categories = cats.map((c) => c.name);
  const sp = await searchParams;
  return (
    <ProductsClient
      products={rows.map(({ imageAt, ...r }) => ({
        ...r,
        imageUrl: r.hasImage ? productImageUrl({ id: r.id, imageAt }) : null,
        cost: costs.get(r.id) ?? null,
        waiting: waiting
          .filter((w) => w.productId === r.id)
          .map((w) => ({ orderId: w.orderId, number: w.number, customer: w.customer, phone: w.phone, qty: w.qty, deliveryDate: w.deliveryDate })),
      }))}
      categories={categories}
      suppliers={supplierRows}
      isAdmin={me.role === "admin"}
      initialQuery={(sp.q ?? "").slice(0, 100)}
      initialCategory={categories.includes(sp.category ?? "") ? sp.category : ""}
    />
  );
}
