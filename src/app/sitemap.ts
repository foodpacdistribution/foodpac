import { eq, sql } from "drizzle-orm";
import type { MetadataRoute } from "next";
import { categoryHref } from "@/app/(site)/content";
import { getDb } from "@/lib/db";
import { products } from "@/lib/db/schema";
import { zhPath } from "@/lib/i18n";
import { productImageUrl } from "@/lib/product-image";
import { listCategories } from "@/lib/shop";
import { siteUrl } from "@/lib/site-url";

// Rebuilt hourly so new products reach Google without a redeploy.
export const revalidate = 3600;

/** Each public page in English and at its Chinese /zh address, each pointing at the other. */
function bothLanguages(base: string, entries: MetadataRoute.Sitemap): MetadataRoute.Sitemap {
  return entries.flatMap((e) => {
    const path = e.url.slice(base.length) || "/";
    const languages = { "en-AU": `${base}${path === "/" ? "" : path}`, "zh-CN": `${base}${zhPath(path)}` };
    return [
      { ...e, alternates: { languages } },
      { ...e, url: languages["zh-CN"], alternates: { languages } },
    ];
  });
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return bothLanguages(siteUrl(), await englishPages());
}

async function englishPages(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const pages: MetadataRoute.Sitemap = [
    { url: base, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/products`, changeFrequency: "daily", priority: 0.9 },
    { url: `${base}/seaweed`, changeFrequency: "weekly", priority: 0.9 },
    { url: `${base}/about`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${base}/delivery`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${base}/register`, changeFrequency: "yearly", priority: 0.5 },
    { url: `${base}/terms`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/returns`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.3 },
  ];
  // Encoded: a category can be named in Chinese, and sitemap addresses have to be plain ASCII.
  const category = (name: string) => ({ url: `${base}${encodeURI(categoryHref(name))}`, changeFrequency: "weekly" as const, priority: 0.8 });
  try {
    const db = await getDb();
    const [rows, cats] = await Promise.all([
      db
        .select({ id: products.id, sku: products.sku, at: products.updatedAt, imageAt: products.imageAt, hasImage: sql<boolean>`${products.image} is not null` })
        .from(products)
        .where(eq(products.active, true)),
      listCategories(db),
    ]);
    // Only categories with something on sale (an empty category page is thin content), in menu
    // order; ones kept out of the menus a little lower.
    return [
      ...pages,
      ...cats.filter((c) => c.n > 0).map((c) => (c.showInMenu ? category(c.name) : { ...category(c.name), priority: 0.7 })),
      // With its photo, so products can turn up in Google Images too.
      ...rows.map((p) => ({
        url: `${base}/products/${encodeURIComponent(p.sku)}`,
        lastModified: p.at,
        changeFrequency: "weekly" as const,
        priority: 0.6,
        ...(p.hasImage ? { images: [`${base}${productImageUrl(p)}`] } : {}),
      })),
    ];
  } catch {
    // No database reachable (e.g. during a build without one): just the fixed pages.
    return pages;
  }
}
