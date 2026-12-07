"use server";

import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { deleteCategory, moveCategory, saveCategory } from "@/lib/category-store";
import { getDb } from "@/lib/db";
import { categories } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { UserError } from "@/lib/planning";

/** The website's menus, category pages and the back office lists all show categories. */
function revalidate() {
  revalidatePath("/", "layout");
}

/** Adds a category or saves changes to one (a new English name moves its products with it). */
export async function saveCategoryForm(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(STAFF);
    const get = (k: string) => String(form.get(k) ?? "");
    const id = get("id") || null;
    const r = await saveCategory(await getDb(), id, {
      name: get("name"),
      nameZh: get("nameZh"),
      description: get("description"),
      descriptionZh: get("descriptionZh"),
      showInMenu: form.get("showInMenu") === "on",
    });
    revalidate();
    return { message: !id ? "Category added" : r.moved ? `Category saved · ${r.moved} products moved to the new name` : "Category saved" };
  });
}

export async function moveCategoryBy(id: string, by: -1 | 1) {
  return attempt(async () => {
    await assertUser(STAFF);
    await moveCategory(await getDb(), id, by);
    revalidate();
  });
}

export async function setCategoryInMenu(id: string, showInMenu: boolean) {
  return attempt(async () => {
    await assertUser(STAFF);
    await (await getDb()).update(categories).set({ showInMenu, updatedAt: new Date() }).where(eq(categories.id, id));
    revalidate();
    return { message: showInMenu ? "Shown in the website's menu" : "Hidden from the website's menu" };
  });
}

/** Deletes a category, moving any products it has to another first. Admins only, like deleting products. */
export async function removeCategory(id: string, moveTo: string | null) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (user.role !== "admin") throw new UserError("Only an admin can delete categories.");
    const r = await deleteCategory(await getDb(), id, moveTo);
    revalidate();
    return { message: r.moved ? `“${r.name}” deleted · ${r.moved} products moved` : `“${r.name}” deleted` };
  });
}
