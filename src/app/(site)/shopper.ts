import "server-only";
import { redirect } from "next/navigation";
import { getCurrentCustomer, getCurrentUser, PIPELINE } from "@/lib/auth/dal";
import { CHOOSE_SHOP } from "@/lib/auth/session";
import { type Shopper, STAFF_VIEWER } from "@/lib/shop";

/**
 * Who is browsing the shop: the signed-in customer (or an admin, who shops on an account of their own), or
 * other signed-in staff (office and sales), who see list prices so they can check what customers see.
 * `viewer` is whoever has a cart.
 */
export async function getShopper(): Promise<{ viewer: Awaited<ReturnType<typeof getCurrentCustomer>>; shopper: Shopper }> {
  const viewer = await getCurrentCustomer();
  if (viewer) return { viewer, shopper: viewer.customer };
  const user = await getCurrentUser();
  // Several shops, and none chosen (one was added to the login, or taken off it, since they signed in).
  if (user?.mustChooseShop) redirect(CHOOSE_SHOP);
  return { viewer: null, shopper: user && PIPELINE.includes(user.role) ? STAFF_VIEWER : null };
}
