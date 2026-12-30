import { Clock, Heart, Mail, Phone, ShoppingCart, UserRound } from "lucide-react";
import { AccountMenu } from "@/components/account-menu";
import { LanguageSwitch } from "@/components/language-switch";
import { ActingStrip } from "@/components/acting-strip";
import { ShopStrip } from "@/components/shop-strip";
import { CustomerNotices } from "@/components/customer-notices";
import { noticesToShow } from "@/lib/notices";
import Link from "@/components/link";
import { Logo } from "@/components/brand";
import { getCurrentCustomer, getCurrentUser } from "@/lib/auth/dal";
import { accountLinks } from "@/lib/account";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { AccountHeld } from "@/components/account-held";
import { isHeld } from "@/lib/holds";
import { canSeePrices, getCart, quote } from "@/lib/shop";
import { categoryHref, SITE } from "./content";
import { categoryCounts, stockedCategories } from "./live-categories";
import { siteInfo } from "./site-info";
import { BackToTop } from "./back-to-top";
import { CartBadge } from "./cart-badge";
import { CartBar } from "./cart-bar";
import { CartCount } from "./cart-count";
import { CartButton, CartDrawer } from "./cart-drawer";
import { CategoryNav } from "./category-nav";
import { PageMotion } from "./page-motion";
import { HeaderTuck } from "./header-tuck";
import { SearchBox } from "./search-box";
import { SiteAnalytics } from "./site-analytics";
import { GoogleAdsTag } from "./google-ads";
import { adsConfig, NO_ADS_COOKIE } from "@/lib/google-ads";
import { cookies } from "next/headers";
import { T } from "@/components/i18n";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb();
  const [user, viewer, settings, counts] = await Promise.all([getCurrentUser(), getCurrentCustomer(), getSettings(db), categoryCounts(db)]);
  const ranges = stockedCategories(counts);
  const site = siteInfo(settings);
  // Only for an owner of several: everyone else has the one.
  const shop = user && user.shops.length > 1 ? user.shops.find((s) => s.id === user.customerId) : undefined;
  // What's in the cart, for the badge and the phone's cart bar (count, total, how far from free delivery).
  const [lines, notices] = viewer ? await Promise.all([getCart(db, viewer.customer), noticesToShow(db)]) : [[], []];
  const cartCount = lines.reduce((t, l) => t + l.qty, 0);
  const priced = !!viewer && canSeePrices(viewer.customer);
  const q = lines.length && priced ? quote(lines, settings) : null;
  // Google Ads measures customers and visitors only: never staff (nor staff in a customer's account),
  // nor a browser that turned it off on the privacy page.
  const ads = adsConfig(settings);
  const measured = !!ads && (!user || (user.role === "customer" && !user.actingFor)) && !(await cookies()).has(NO_ADS_COOKIE);
  const freeGap = q && q.deliveryFeeCents > 0 && settings.freeDeliveryOverCents > 0 ? settings.freeDeliveryOverCents - q.subtotalCents : 0;

  return (
    // A column the height of the window: on short pages the content grows and the footer sits at the bottom.
    <div className="shop flex min-h-dvh flex-col bg-cream text-leaf-950">
      {/* On phones the logo row scrolls away and search and categories stay, leaving more of the screen for products. */}
      <header className="site-header shop-header sticky -top-16 z-40 border-b border-leaf-950/15 bg-cream md:top-0">
        <HeaderTuck />
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Foodpac Distribution home">
            <Logo className="h-9 sm:h-11" priority />
                      </Link>
          <SearchBox className="hidden flex-1 md:flex" />
          <nav className="ml-auto flex items-center gap-1 text-sm font-medium">
            {user ? (
              <AccountMenu name={user.name} email={user.email} role={user.role} subtitle={user.role === "customer" ? viewer?.customer.name : undefined} links={accountLinks(user.role, !!user.actingFor)} />
            ) : (
              <>
                <LanguageSwitch className="mr-1 hidden sm:inline-flex" />
                <Link href="/login" className="flex h-10 items-center gap-1.5 rounded-md px-3 hover:bg-leaf-950/5">
                  {/* The smallest phones (320px) only have room for the words. */}
                  <UserRound className="size-4 max-[359px]:hidden" /> {" "}<T>{"Sign in"}</T></Link>
                <Link href="/register" className="hidden h-10 items-center rounded-md bg-leaf-800 px-4 font-semibold text-white hover:bg-leaf-900 sm:flex">
                  <T>{"Open an account"}</T></Link>
              </>
            )}
            {viewer && (
              <Link href="/portal/list" className="flex size-10 items-center justify-center rounded-md hover:bg-leaf-950/5" aria-label="My list" title="My list">
                <Heart className="size-4" />
              </Link>
            )}
            {viewer && (
              <CartButton label={`Cart, ${cartCount} items`} className="relative flex h-10 items-center gap-1.5 rounded-md px-3 hover:bg-leaf-950/5">
                <ShoppingCart className="size-4" />
                <span className="hidden sm:inline">
                  <T>{"Cart"}</T>
                </span>
                <CartBadge count={cartCount} />
              </CartButton>
            )}
          </nav>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-3 md:hidden">
          <SearchBox className="flex" />
        </div>
        <nav className="border-t border-leaf-950/10" aria-label="Categories">
          <CategoryNav
            items={[
              { href: "/products", label: "All products" },
              { href: "/seaweed", label: "Seaweed" },
              ...ranges.map((c) => ({ href: categoryHref(c.title), label: c.title })),
              ...(viewer ? [{ href: "/portal/quick-order", label: "Quick order" }] : []),
              // Both are in the footer too: the row is kept to what fits, so no link is cut off at its end.
              ...(user ? [] : [{ href: "/#contact", label: "Contact" }]),
            ]}
          />
        </nav>
        {shop && <ShopStrip shop={shop} shops={user!.shops} />}
        {user && user.role !== "customer" && <ActingStrip shop={user.actingFor} />}
      </header>
      {/* Notices from the office, for signed-in customers (back office: Customer Notices). */}
      <CustomerNotices notices={notices} className="max-w-6xl sm:px-6" />
      {viewer && isHeld(viewer.customer) && <AccountHeld phone={site.phone} className="max-w-6xl sm:px-6" />}


      {/* Links carry the "nav" type (components/link.tsx): only they move the page. Anything else (the
          page refreshing after a cart change, a filter) just updates in place. */}
      <PageMotion className="flex-1">
        <CartCount count={cartCount}>{children}</CartCount>
      </PageMotion>

      <BackToTop />

      <footer className="bg-leaf-950 text-leaf-100/70">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:grid-cols-2 sm:px-6 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div className="leading-tight">
            <Logo badge className="h-11" />
            <p className="mt-4 max-w-xs text-sm">
              <T>{SITE.tagline}</T> <T>{"Serving"}</T> <T>{SITE.serviceArea}</T>.
            </p>
            <ul className="mt-4 space-y-1.5 text-sm">
              <li className="flex items-center gap-2">
                <Clock className="size-3.5 text-leaf-100/50" /> <T>{site.hours}</T>
              </li>
              {site.phone && (
                <li>
                  <a href={`tel:${site.phone.replace(/\s/g, "")}`} className="flex items-center gap-2 py-2 hover:text-white sm:py-0">
                    <Phone className="size-3.5 text-leaf-100/50" /> {site.phone}
                  </a>
                </li>
              )}
              {site.email && (
                <li>
                  <a href={`mailto:${site.email}`} className="flex items-center gap-2 py-2 hover:text-white sm:py-0">
                    <Mail className="size-3.5 text-leaf-100/50" /> {site.email}
                  </a>
                </li>
              )}
            </ul>
          </div>
          <div className="space-y-0 text-sm sm:space-y-2">
            <p className="pb-1 text-xs font-semibold text-white"><T>{"Categories"}</T></p>
            {ranges.map((c) => (
              <Link key={c.title} href={categoryHref(c.title)} className="block py-2 hover:text-white sm:py-0">
                <T>{c.title}</T>
              </Link>
            ))}
          </div>
          <div className="space-y-0 text-sm sm:space-y-2">
            <p className="pb-1 text-xs font-semibold text-white"><T>{"Shop"}</T></p>
            <Link href="/products" className="block py-2 hover:text-white sm:py-0">
              <T>{"All products"}</T></Link>
            <Link href="/seaweed" className="block py-2 hover:text-white sm:py-0">
              <T>{"Seaweed"}</T></Link>
            <Link href="/about" className="block py-2 hover:text-white sm:py-0">
              <T>{"About us"}</T></Link>
            <Link href="/#how-it-works" className="block py-2 hover:text-white sm:py-0">
              <T>{"How it works"}</T></Link>
            <Link href="/delivery" className="block py-2 hover:text-white sm:py-0">
              <T>{"Delivery areas"}</T></Link>
            <Link href="/#contact" className="block py-2 hover:text-white sm:py-0">
              <T>{"Contact us"}</T></Link>
          </div>
          <div className="space-y-0 text-sm sm:space-y-2">
            <p className="pb-1 text-xs font-semibold text-white"><T>{"Account"}</T></p>
            {!viewer && (
              <Link href="/register" className="block py-2 hover:text-white sm:py-0">
                <T>{"Open an account"}</T></Link>
            )}
            <Link href="/portal" className="block py-2 hover:text-white sm:py-0">
              <T>{"My orders"}</T></Link>
            {viewer && (
              <Link href="/portal/quick-order" className="block py-2 hover:text-white sm:py-0">
                <T>{"Quick order"}</T></Link>
            )}
            <Link href="/login" className="block py-2 hover:text-white sm:py-0">
              <T>{"Staff & driver login"}</T></Link>
          </div>
        </div>
        <div className="border-t border-white/10">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-4 text-xs text-leaf-100/60 sm:px-6">
            <p>© {new Date().getFullYear()} {SITE.legalName}{site.abn && ` · ABN ${site.abn}`}<T>{". Prices exclude GST unless shown otherwise."}</T></p>
            <nav aria-label="Legal" className="flex flex-wrap gap-x-4">
              <Link href="/terms" className="py-2 hover:text-white sm:py-0"><T>{"Terms of sale"}</T></Link>
              <Link href="/returns" className="py-2 hover:text-white sm:py-0"><T>{"Returns and refunds"}</T></Link>
              <Link href="/privacy" className="py-2 hover:text-white sm:py-0"><T>{"Privacy policy"}</T></Link>
            </nav>
          </div>
        </div>
      </footer>
      {viewer && <CartDrawer shop={shop?.name ?? user?.actingFor?.name} />}
      {viewer && <CartBar count={cartCount} totalCents={q?.totalCents ?? 0} minGapCents={q?.belowMinimum ? settings.minOrderCents - q.subtotalCents : 0} freeGapCents={Math.max(0, freeGap)} freeOverCents={q && settings.deliveryFeeCents > 0 && settings.freeDeliveryOverCents > 0 ? settings.freeDeliveryOverCents : 0} />}
      <SiteAnalytics />
      {measured && <GoogleAdsTag ads={ads!} />}
    </div>
  );
}
