import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "@/components/link";
import { JsonLd } from "@/components/json-ld";
import { getDb } from "@/lib/db";
import { getDepots, getSettings } from "@/lib/planning";
import { livePosters } from "@/lib/posters";
import { listCatalog, posterPhotos, recentlyBought } from "@/lib/shop";
import { siteUrl } from "@/lib/site-url";
import { categoryHref, POSTERS, SITE } from "./content";
import { HeroCarousel } from "./hero-carousel";
import { categoryCounts, stockedCategories } from "./live-categories";
import { PosterSlide, UploadedPosterSlide } from "./posters";
import { Contact, HowItWorks } from "./sections";
import { postalAddress, siteInfo, SITE_DESCRIPTION } from "./site-info";
import { shareCard } from "./share-card";
import { ProductCard, ProductCount, ProductImage, SHELF } from "./shop-ui";
import { T, Tx } from "@/components/i18n";
import { cx } from "@/components/ui";
import { getT, languageAlternates } from "@/lib/i18n/server";
import { getShopper } from "./shopper";

export async function generateMetadata(): Promise<Metadata> {
  const [alternates, tr] = await Promise.all([languageAlternates("/"), getT()]);
  // Its own address in the preview (the site-wide one is the English home page's, also on /zh).
  return { alternates, openGraph: await shareCard({ title: SITE.name, description: tr(SITE_DESCRIPTION), url: alternates.canonical }) };
}

export default async function HomePage() {
  const { viewer, shopper } = await getShopper();
  const customer = viewer?.customer ?? null;
  const db = await getDb();
  const [featured, others, counts, recent, [depot], photos, settings, uploaded] = await Promise.all([
    listCatalog(db, shopper, { featured: true, limit: 8 }),
    // To top up the shelf when fewer than 8 are featured (loaded alongside, not after).
    listCatalog(db, shopper, { limit: 16, inStockFirst: true }),
    categoryCounts(db),
    customer ? recentlyBought(db, customer, 4) : Promise.resolve([]),
    getDepots(db),
    // Product photos for the posters that show some.
    Promise.all(POSTERS.map((p) => (p.art === "products" && !p.image ? posterPhotos(db, p.categories ?? []) : Promise.resolve([])))),
    getSettings(db),
    livePosters(db),
  ]);
  // Posters uploaded in the back office come first; the built-in ones follow unless switched off
  // there (and always show when nothing uploaded is live, so the top of the page is never empty).
  const builtIn = uploaded.length === 0 || settings.builtInPosters;
  const site = siteInfo(settings);
  // Featured first, topped up with the rest of the range, in whole rows of 4 so the shelf has no gaps.
  const shelf = [...featured, ...others.filter((o) => !featured.some((f) => f.id === o.id))].slice(0, 8);
  const popular = shelf.length > 4 ? shelf.slice(0, Math.floor(shelf.length / 4) * 4) : shelf;
  const total = counts.reduce((t, c) => t + c.n, 0);
  const ranges = stockedCategories(counts);
  // One product photo for each range, for its tile.
  const rangePhotos = await posterPhotos(
    db,
    ranges.map((r) => r.title),
    ranges.length,
  );
  // A small number ("1 product") reads as an empty shop; the count only shows once it says something.
  const showCount = total >= 20 && ranges.length >= 2;

  // Tells Google who the business is (name, logo, where, when, how to reach it): what it draws on
  // for the business panel beside the results. The address is the depot's unless one is set in content.ts.
  const base = siteUrl();
  const address = site.address || depot?.address;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": ["Organization", "WholesaleStore"],
        "@id": `${base}/#organization`,
        name: SITE.name,
        legalName: SITE.legalName,
        url: base,
        logo: `${base}/brand/foodpac-logo-square.png`,
        image: `${base}/opengraph-image.png`,
        description: `${SITE.tagline} Wholesale food packaging, consumables and dry goods for cafés, restaurants and takeaway shops across Brisbane and ${SITE.serviceArea}.`,
        areaServed: [
          { "@type": "City", name: "Brisbane" },
          { "@type": "AdministrativeArea", name: SITE.serviceArea },
        ],
        // What the business is about, in both languages its customers search in.
        knowsAbout: [
          "Food packaging",
          "Takeaway containers",
          "Disposable food containers",
          "Coffee cups and lids",
          "Paper bags",
          "Disposable cutlery",
          "Commercial cleaning supplies",
          "食品打包盒",
          "外卖餐盒",
          "一次性餐盒",
          "食品包装",
          "餐饮用品批发",
        ],
        knowsLanguage: ["en", "zh"],
        openingHours: site.openingHours,
        ...(address ? { address: postalAddress(address) } : {}),
        ...(depot ? { geo: { "@type": "GeoCoordinates", latitude: depot.lat, longitude: depot.lng } } : {}),
        ...(site.phone ? { telephone: site.phone } : {}),
        ...(site.email ? { email: site.email } : {}),
        ...(site.abn ? { taxID: site.abn } : {}),
        ...(SITE.sameAs.length ? { sameAs: SITE.sameAs } : {}),
        hasOfferCatalog: {
          "@type": "OfferCatalog",
          name: "Products",
          itemListElement: ranges.map((c) => ({ "@type": "OfferCatalog", name: c.title, url: `${base}${categoryHref(c.title)}` })),
        },
      },
      {
        "@type": "WebSite",
        "@id": `${base}/#website`,
        url: base,
        name: SITE.name,
        publisher: { "@id": `${base}/#organization` },
        potentialAction: { "@type": "SearchAction", target: `${base}/products?q={search_term_string}`, "query-input": "required name=search_term_string" },
      },
    ],
  };

  return (
    <main>
      <JsonLd data={jsonLd} />
      <HeroCarousel
        slides={[
          ...uploaded.map((poster, i) => ({
            id: poster.id,
            tab: poster.name,
            content: <UploadedPosterSlide poster={poster} first={i === 0} />,
          })),
          ...(builtIn ? POSTERS : []).map((poster, i) => ({
            id: poster.id,
            tab: poster.tab,
            content: <PosterSlide poster={poster} first={uploaded.length === 0 && i === 0} signedIn={!!viewer} counts={counts} photos={photos[i]} />,
          })),
        ]}
      />

      {/* The plain facts, right under the posters. */}
      <section className="border-b border-leaf-950/10 bg-white">
        <ul className="mx-auto grid max-w-6xl grid-cols-2 px-4 sm:px-6 lg:grid-cols-4">
          {[
            showCount
              ? { title: <ProductCount n={total} />, text: <T vars={{ n: ranges.length }}>{"Across {n} ranges"}</T> }
              : { title: <T>{"Order online"}</T>, text: <T>{"Any time, at your trade prices"}</T> },
            { title: <T>{"Weekday delivery runs"}</T>, text: <T>{SITE.serviceArea}</T> },
            { title: <T>{"Proof on every drop"}</T>, text: <T>{"Photo and signature at the door"}</T> },
            { title: <T>{"Your trade prices"}</T>, text: <T>{"One account, one invoice"}</T> },
          ].map(({ title, text }, i) => (
            <li key={i} className="border-leaf-950/10 py-4 leading-tight max-lg:odd:pr-4 max-lg:even:border-l max-lg:even:pl-4 max-lg:[&:nth-child(n+3)]:border-t lg:border-l lg:px-5 lg:first:border-l-0 lg:first:pl-0">
              <span className="block text-sm font-semibold">{title}</span>
              <span className="mt-0.5 block text-xs text-leaf-900/55">{text}</span>
            </li>
          ))}
        </ul>
      </section>

      {recent.length > 0 && (
        <Shelf title={<T>{"Buy again"}</T>} link={{ href: "/portal/quick-order", label: "Quick order" }}>
          {recent.map((p) => (
            <ProductCard key={p.id} p={p} signedIn morph />
          ))}
        </Shelf>
      )}

      <section className="mx-auto max-w-6xl px-4 pt-9 sm:px-6 sm:pt-12">
        <SectionHead title={<T>{"Shop by range"}</T>} link={{ href: "/products", label: "All products" }} />
        {/* Each range as a tile with one of its products, like a section opener in a printed catalogue. */}
        <div className="mt-6 grid grid-cols-2 gap-x-3 gap-y-6 sm:gap-x-4 sm:gap-y-9 lg:grid-cols-3 lg:gap-x-6">
          {ranges.map(({ title, text, icon: Icon }) => {
            const photo = rangePhotos.find((p) => p.category === title);
            return (
              <Link key={title} href={categoryHref(title)} className="press reveal group block">
                <div className="overflow-hidden rounded-xl">
                  {photo ? (
                    <ProductImage p={photo} sizes="(min-width: 1024px) 360px, 50vw" className="aspect-[4/3] lg:aspect-[3/2]" />
                  ) : (
                    <div className="grid aspect-[4/3] place-items-center bg-[#f1ebdf] lg:aspect-[3/2]">
                      <Icon className="size-10 text-leaf-900/25" strokeWidth={1.25} aria-hidden />
                    </div>
                  )}
                </div>
                <div className="mt-3 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                  <span className="font-display text-base font-semibold tracking-tight underline-offset-4 group-hover:underline sm:text-lg">
                    <T>{title}</T>
                  </span>
                  <span className="shrink-0 text-xs text-leaf-900/50 tabular-nums">
                    <ProductCount n={counts.find((c) => c.name === title)?.n ?? 0} />
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-leaf-900/60 max-sm:hidden">
                  <T>{text}</T>
                </p>
              </Link>
            );
          })}
        </div>
      </section>

      <Shelf title={featured.length ? "Popular products" : "Products"} link={{ href: "/products", label: "See all" }}>
        {popular.map((p) => (
          // A product also in "Buy again" glides into its page from there (one of each on a page).
          <ProductCard key={p.id} p={p} signedIn={!!viewer} morph={!recent.some((r) => r.id === p.id)} />
        ))}
      </Shelf>

      {viewer && (
        <section className="mx-auto max-w-6xl px-4 pt-6 pb-4 sm:px-6">
          <Link href="/portal/quick-order" className="group flex items-center gap-4 rounded-lg border border-leaf-950/15 bg-white p-5 hover:border-leaf-950/30">
            <span className="flex-1">
              <span className="block font-semibold"><T>{"Quick order by SKU"}</T></span>
              <span className="block text-sm text-leaf-900/65"><T>{"Paste your usual list of codes and quantities and check out in a minute."}</T></span>
            </span>
            <ArrowRight className="size-5 text-leaf-900/50 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </section>
      )}

      <div className="mt-14">
        <HowItWorks site={site} />
        <Contact site={site} />
      </div>
    </main>
  );
}

function SectionHead({ title, link }: { title: React.ReactNode; link: { href: string; label: string } }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-leaf-950/15 pb-3">
      <h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">{<Tx>{title}</Tx>}</h2>
      <Link href={link.href} className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-leaf-800 hover:underline hover:underline-offset-2">
        <T>{link.label}</T> <ArrowRight className="size-3.5" />
      </Link>
    </div>
  );
}

function Shelf({ title, link, children }: { title: React.ReactNode; link: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <section className="mx-auto max-w-6xl px-4 pt-9 sm:px-6 sm:pt-12">
      <SectionHead title={title} link={link} />
      <div className={cx("mt-4 sm:mt-6", SHELF)}>{children}</div>
    </section>
  );
}
