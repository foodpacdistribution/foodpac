import { Check, Download, PackageSearch } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { cx } from "@/components/ui";
import { getDb } from "@/lib/db";
import { canSeePrices, countCatalog, listCatalog, type Sort, SORTS } from "@/lib/shop";
import { categoryHref, categoryInfo, SITE } from "../../content";
import { ProductCard } from "../../shop-ui";
import { CatalogView, ProductGrid, SortSelect, ViewToggle } from "../../catalog-view";
import { type CatalogLayout, VIEW_COOKIE } from "../../catalog-layout";
import { cookies } from "next/headers";
import { T } from "@/components/i18n";
import { getT, languageAlternates } from "@/lib/i18n/server";
import { getShopper } from "../../shopper";
import { shareCard } from "../../share-card";

type Search = { q?: string; category?: string; sort?: string; stock?: string; show?: string };

/** Products per batch; "Show more" adds another. */
const BATCH = 60;

export async function generateMetadata({ searchParams }: { searchParams: Promise<Search> }): Promise<Metadata> {
  const sp = await searchParams;
  // Searches and filtered or sorted lists repeat other pages: keep them out of the index.
  const tr = await getT();
  if (sp.q || sp.sort || sp.stock || sp.show) return { title: tr("Products"), robots: { index: false, follow: true } };
  if (sp.category) return { title: tr(sp.category), alternates: { canonical: categoryHref(sp.category) } };
  const description = tr("Takeaway packaging, cups, bags, cutlery, cleaning supplies and dry goods at trade prices, delivered across {area}.", { area: tr(SITE.serviceArea) });
  const alternates = await languageAlternates("/products");
  return {
    title: tr("All products"),
    description,
    alternates,
    openGraph: await shareCard({ title: `${tr("All products")} · ${SITE.name}`, description, url: alternates.canonical }),
  };
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const q = sp.q?.trim().slice(0, 100) || undefined;
  const category = sp.category?.slice(0, 100) || undefined;
  const { viewer, shopper } = await getShopper();
  // Staff see list prices too, so they can sort by them.
  const staff = !!shopper && "staff" in shopper;
  const pricesShown = (!!viewer && canSeePrices(viewer.customer)) || staff;
  const sort = (Object.keys(SORTS) as Sort[]).find((k) => k === sp.sort && (pricesShown || !k.startsWith("price")));
  const inStock = sp.stock === "1";
  // A batch at a time: hundreds of product photos at once would make the page slow on a phone.
  const show = Math.min(Math.max(BATCH, Math.ceil((Number(sp.show) || BATCH) / BATCH) * BATCH), 5000);
  const db = await getDb();
  const [items, found] = await Promise.all([
    listCatalog(db, shopper, { q, category, sort, inStock, limit: show, inStockFirst: true }),
    countCatalog(db, { q, category, inStock }),
  ]);
  const sorts = (Object.keys(SORTS) as Sort[]).filter((k) => pricesShown || !k.startsWith("price"));
  const layout: CatalogLayout = (await cookies()).get(VIEW_COOKIE)?.value === "list" ? "list" : "grid";
  const qs = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { q, category, sort, stock: inStock ? "1" : undefined, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `/products${u.size ? `?${u}` : ""}`;
  };

  // The category menu beside this is in ../layout.tsx, so it stays put while the list changes.
  return (
    <CatalogView initial={layout}>
        {category && !q ? (
          <CategoryBanner name={category} />
        ) : (
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">{q ? `Results for “${q}”` : <T>{"All products"}</T>}</h1>
        )}
        <p className={cx("text-sm text-leaf-900/60", category && !q ? "mt-4" : "mt-1")}>
          <T vars={{ n: found }}>{found === 1 ? "{n} product" : "{n} products"}</T>
          {q && category && ` in ${category}`}
          {staff && (
            <>
              {" · "}
              <T>{"List prices (staff view)"}</T>
            </>
          )}
          {pricesShown && !staff && (
            <>
              {" · "}
              <a href="/portal/price-list" className="inline-flex items-center gap-1 font-semibold text-leaf-700 hover:underline">
                <Download className="size-3.5" /> <T>{"Download my price list"}</T>
              </a>
            </>
          )}
          {!viewer && !staff && (
            <>
              {" · "}
              <Link href="/login?next=%2Fproducts" className="font-semibold text-leaf-700 hover:underline">
                <T>{"Sign in"}</T></Link>{" "}
              <T>{"to see your prices"}</T></>
          )}
        </p>
        <div className="mt-4 flex items-center gap-2 text-sm">
          {/* Phones: the sort order in one compact menu; wider screens: the choices side by side. */}
          <div className="flex min-w-0 flex-1 sm:hidden">
            <SortSelect value={sort ?? "name"} options={sorts.map((k) => ({ value: k, label: SORTS[k], href: qs({ sort: k === "name" ? undefined : k }) }))} />
          </div>
          <div className="hidden flex-wrap items-center gap-2 sm:flex">
            {sorts.map((k) => (
              <Link
                key={k}
                href={qs({ sort: k === "name" && !sort ? undefined : k })}
                scroll={false}
                className={cx(
                  "rounded-md px-3 py-1.5 transition-colors",
                  (sort ?? "name") === k ? "bg-leaf-950 font-medium text-white" : "bg-white text-leaf-900/75 ring-1 ring-leaf-950/15 hover:ring-leaf-950/35",
                )}
              >
                <T>{SORTS[k]}</T>
              </Link>
            ))}
          </div>
          <Link
            href={qs({ stock: inStock ? undefined : "1" })}
            scroll={false}
            className={cx(
              "ml-auto flex h-9 shrink-0 items-center gap-2 rounded-md px-3 whitespace-nowrap transition-colors",
              inStock ? "bg-leaf-950 font-medium text-white" : "bg-white text-leaf-900/75 ring-1 ring-leaf-950/15 hover:ring-leaf-950/35",
            )}
          >
            <span className={cx("grid size-4 place-items-center rounded-sm border", inStock ? "border-white bg-white text-leaf-950" : "border-leaf-900/35")}>
              {inStock && <Check className="size-3" strokeWidth={3} />}
            </span>
            <T>{"In stock only"}</T>
          </Link>
          <ViewToggle />
        </div>
        {items.length === 0 ? (
          <div className="mt-8 rounded-lg border border-leaf-950/15 bg-white px-6 py-14 text-center">
            <PackageSearch className="mx-auto size-8 text-leaf-900/35" strokeWidth={1.5} />
            {category && !q && !inStock ? (
              <>
                <p className="mt-3 font-semibold"><T>{"Products for this range are coming soon"}</T></p>
                <p className="mt-1 text-sm text-leaf-900/60"><T>{"Tell us what you need and we'll quote it, we can usually source it."}</T></p>
                <Link href="/#contact" className="mt-4 inline-flex h-10 items-center rounded-md bg-leaf-800 px-5 text-sm font-semibold text-white hover:bg-leaf-900">
                  <T>{"Ask for a quote"}</T>
                </Link>
              </>
            ) : (
              <>
                <p className="mt-3 font-semibold"><T>{"Nothing found"}</T></p>
                <p className="mt-1 text-sm text-leaf-900/60"><T>{"Try another word or SKU, or ask us — we can usually source it."}</T></p>
              </>
            )}
          </div>
        ) : (
          <ProductGrid>
            {items.map((p, i) => (
              <ProductCard key={p.id} p={p} signedIn={!!viewer} morph eager={i < 4} />
            ))}
          </ProductGrid>
        )}
        {found > items.length && (
          <div className="mt-8 flex flex-col items-center gap-2">
            <Link
              href={qs({ show: String(show + BATCH) })}
              scroll={false}
              className="inline-flex h-11 items-center rounded-md bg-white px-6 text-sm font-semibold text-leaf-900 ring-1 ring-leaf-950/20 transition-colors hover:bg-leaf-50 hover:ring-leaf-950/35"
            >
              <T vars={{ n: found - items.length }}>{"Show more ({n} more)"}</T>
            </Link>
            <p className="text-xs text-leaf-900/55">
              <T vars={{ n: items.length, total: found }}>{"Showing {n} of {total}"}</T>
            </p>
          </div>
        )}
    </CatalogView>
  );
}

/** The chosen category's heading and blurb. */
function CategoryBanner({ name }: { name: string }) {
  const { text } = categoryInfo(name);
  return (
    <div className="border-b border-leaf-950/15 pb-4">
      <p className="text-sm text-leaf-900/55">
        <Link href="/products" className="hover:underline">
          <T>{"All products"}</T>
        </Link>{" "}
        / <T>{name}</T>
      </p>
      <h1 className="mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
        <T>{name}</T>
      </h1>
      {text && (
        <p className="mt-1.5 max-w-xl text-leaf-900/70">
          <T>{text}</T>
        </p>
      )}
    </div>
  );
}
