import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { listShopCategories } from "@/lib/category-store";
import { getDb } from "@/lib/db";
import { CategoriesClient } from "./categories-client";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage() {
  const me = await requireUser(STAFF);
  const rows = await listShopCategories(await getDb());
  return <CategoriesClient categories={rows} isAdmin={me.role === "admin"} />;
}
