import { eq, sql } from "drizzle-orm";
import { Clock, ShoppingCart, Store } from "lucide-react";
import Link from "@/components/link";
import { ViewTransition } from "react";
import { ActingStrip } from "@/components/acting-strip";
import { ShopStrip } from "@/components/shop-strip";
import { CustomerNotices } from "@/components/customer-notices";
import { noticesToShow } from "@/lib/notices";
import { AccountMenu } from "@/components/account-menu";
import { LiveRefresh } from "@/components/live-refresh";
import { Logo } from "@/components/brand";
import { AccountHeld } from "@/components/account-held";
import { siteInfo } from "@/app/(site)/site-info";
import { requireShopper } from "@/lib/auth/dal";
import { isHeld } from "@/lib/holds";
import { getSettings } from "@/lib/planning";
import { accountLinks } from "@/lib/account";
import { getDb } from "@/lib/db";
import { cartItems, customers } from "@/lib/db/schema";
import { CartBadge } from "@/app/(site)/cart-badge";
import { PortalNav } from "./portal-nav";
import { T } from "@/components/i18n";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await requireShopper();
  const db = await getDb();
  const [c] = user.customerId ? await db.select().from(customers).where(eq(customers.id, user.customerId)).limit(1) : [];
  const [[{ n: cartCount }], notices] = c
    ? await Promise.all([db.select({ n: sql<number>`coalesce(sum(${cartItems.qty}), 0)::int` }).from(cartItems).where(eq(cartItems.customerId, c.id)), noticesToShow(db)])
    : [[{ n: 0 }], []];

  // Only for an owner of several: everyone else has the one.
  const shop = user.shops.length > 1 ? user.shops.find((s) => s.id === user.customerId) : undefined;

  return (
    <div className="print-plain min-h-dvh bg-cream text-leaf-950">
      <header className="site-header no-print sticky top-0 z-30 border-b border-leaf-950/10 bg-cream">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 px-4">
          <Link href="/" className="flex min-w-0 items-center gap-2.5">
            <Logo className="h-9" />
            <span className="min-w-0 border-l border-leaf-950/15 pl-2.5 leading-tight">
              {/* Phones have no room for both: the name alone, over two lines if it needs them. */}
              <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-leaf-800 max-sm:hidden"><T>{"My account"}</T></span>
              <span className="text-xs text-leaf-900/60 max-sm:line-clamp-2 sm:block sm:truncate">{c?.name ?? user.name}</span>
            </span>
          </Link>
          <div className="flex items-center gap-1 text-xs font-medium">
            <Link href="/products" className="flex h-9 items-center gap-1.5 rounded-md px-3 text-leaf-900/80 hover:bg-leaf-950/5">
              <Store className="size-4 sm:size-3.5" /> <span className="max-sm:sr-only"><T>{"Shop"}</T></span>
            </Link>
            <Link href="/cart" className="relative flex h-9 items-center gap-1.5 rounded-md px-3 text-leaf-900/80 hover:bg-leaf-950/5">
              <ShoppingCart className="size-4 sm:size-3.5" /> <span className="max-sm:sr-only"><T>{"Cart"}</T></span>
              <CartBadge count={cartCount} />
            </Link>
            <AccountMenu name={user.name} email={user.email} role={user.role} subtitle={user.role === "customer" ? c?.name : undefined} links={accountLinks(user.role, !!user.actingFor)} />
          </div>
        </div>
        <PortalNav />
        {shop && <ShopStrip shop={shop} shops={user.shops} />}
        {user.role !== "customer" && <ActingStrip shop={user.actingFor} className="max-w-5xl" />}
      </header>
      {/* Notices from the office (back office: Customer Notices). */}
      <CustomerNotices notices={notices} />
      {c && isHeld(c) && <AccountHeld phone={siteInfo(await getSettings(db)).phone} />}
      {c && !c.approved && (
        <div className="no-print border-b border-amber-200 bg-amber-50">
          <p className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-2.5 text-sm text-amber-900">
            <Clock className="size-4 shrink-0" /> {" "}<T>{"Thanks for registering. We're checking your account; prices and ordering open as soon as it's approved."}</T></p>
        </div>
      )}
      <main className="print-plain mx-auto w-full max-w-5xl px-4 py-6">
        {/* Crossfade between pages only: live refreshes and saves update in place, without a flash. */}
        <ViewTransition update={{ nav: "auto", default: "none" }} default="none">
          {children}
        </ViewTransition>
      </main>
      <LiveRefresh scope="customer" />
    </div>
  );
}
