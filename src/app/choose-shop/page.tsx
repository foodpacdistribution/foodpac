import { ChevronRight, ShoppingCart, Store } from "lucide-react";
import { inArray, sql } from "drizzle-orm";
import { translatedTitle } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import { chooseShop, logout } from "@/app/actions/auth";
import { Logo } from "@/components/brand";
import { T } from "@/components/i18n";
import { LanguageSwitch } from "@/components/language-switch";
import { cx } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth/dal";
import { homeFor } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { cartItems, customers } from "@/lib/db/schema";
import { ShopButton } from "./shop-button";

export const generateMetadata = translatedTitle("Choose a shop", { robots: { index: false } });

/** An owner of several shops says which one they're ordering for: after signing in with their email, and whenever they switch. */
export default async function ChooseShopPage({ searchParams }: { searchParams: Promise<{ next?: string; shop?: string }> }) {
  const { next, shop } = await searchParams;
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (me.shops.length < 2) redirect(homeFor(me.role));
  const db = await getDb();
  const ids = me.shops.map((s) => s.id);
  const [details, carts] = await Promise.all([
    db.select({ id: customers.id, address: customers.address }).from(customers).where(inArray(customers.id, ids)),
    db.select({ id: cartItems.customerId, n: sql<number>`sum(${cartItems.qty})::int` }).from(cartItems).where(inArray(cartItems.customerId, ids)).groupBy(cartItems.customerId),
  ]);
  const wanted = me.shops.find((s) => s.id === shop);
  return (
    <main className="flex min-h-dvh flex-col bg-cream px-4 py-6 text-leaf-950 sm:px-10">
      <div className="flex items-center justify-between">
        <Logo className="h-10" />
        <LanguageSwitch />
      </div>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">
        <h1 className="font-display text-3xl font-semibold tracking-tight">
          <T>{"Which shop are you ordering for?"}</T>
        </h1>
        <p className="mt-2 text-sm text-leaf-900/65">
          {wanted ? <T vars={{ shop: wanted.name }}>{"That page is {shop}'s. Switch to it to see it."}</T> : <T>{"Each shop has its own cart, prices, orders and invoices. You can switch at any time."}</T>}
        </p>
        <ul className="mt-6 space-y-3">
          {me.shops.map((s) => {
            const address = details.find((d) => d.id === s.id)?.address;
            const n = carts.find((c) => c.id === s.id)?.n ?? 0;
            const now = s.id === me.customerId;
            return (
              <li key={s.id}>
                <form action={chooseShop.bind(null, s.id, next ?? "")}>
                  <ShopButton className={cx("bg-white ring-1", s.id === wanted?.id ? "ring-2 ring-leaf-700" : "ring-leaf-950/12")}>
                    <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-leaf-50 text-leaf-800">
                      <Store className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate text-xs text-leaf-900/60">
                        <span className="font-mono">{s.code}</span>
                        {address && ` · ${address}`}
                      </span>
                      {(now || n > 0) && (
                        <span className="mt-1 flex items-center gap-2 text-xs text-leaf-800">
                          {now && <T>{"Ordering for this shop now"}</T>}
                          {n > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <ShoppingCart className="size-3" /> <T vars={{ n }}>{"{n} in the cart"}</T>
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                    <ChevronRight className="size-5 shrink-0 text-leaf-900/35" />
                  </ShopButton>
                </form>
              </li>
            );
          })}
        </ul>
        <p className="mt-5 text-xs leading-relaxed text-leaf-900/55">
          <T>{"Tip: sign in with a shop's customer code instead of your email to go straight to that shop."}</T>
        </p>
        <form action={logout} className="mt-6">
          <button name="switch" value="1" className="text-sm font-medium text-leaf-900/70 underline underline-offset-4">
            <T>{"Sign out"}</T>
          </button>
        </form>
      </div>
    </main>
  );
}
