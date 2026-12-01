import "server-only";
import { redirect } from "next/navigation";
import type { CurrentUser } from "./auth/dal";
import { CHOOSE_SHOP } from "./auth/session";

/** A page (from an email's link) that belongs to another of this owner's shops: offers to switch to it. Does nothing for anyone else's. */
export function offerOtherShop(user: Pick<CurrentUser, "shops" | "customerId">, customerId: string | null | undefined, path: string) {
  if (customerId && customerId !== user.customerId && user.shops.some((s) => s.id === customerId)) redirect(`${CHOOSE_SHOP}?shop=${customerId}&next=${encodeURIComponent(path)}`);
}
