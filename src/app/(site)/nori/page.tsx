import type { Metadata } from "next";
import Image from "next/image";
import { JsonLd } from "@/components/json-ld";
import { Pack } from "@/components/i18n";
import Link from "@/components/link";
import { cx } from "@/components/ui";
import { getDb } from "@/lib/db";
import { getT, languageAlternates, pageUrl } from "@/lib/i18n/server";
import { type CatalogItem, listCatalog } from "@/lib/shop";
import { AddToCart } from "../add-to-cart";
import { ContactForm } from "../contact-form";
import { SITE } from "../content";
import { OrderingFacts } from "../guest-signup";
import { shareCard } from "../share-card";
import { Price, ProductCard, ProductImage, SHELF, StockLabel } from "../shop-ui";
import { getShopper } from "../shopper";
import { FULL_SHEET_CM, isNori, sheetCm, sheetUse } from "./cuts";

/**
 * Nori on a page of its own (/nori, /zh/nori), for ads and searches: the sizes side by side, drawn
 * to scale, and a way to ask for a price without an account. The products are the shop's own, found
 * by name, so stock, prices and new sizes follow the back office.
 */

/** A sheet of our nori, 604 × 572. */
const SHEET = "/nori/sheet.jpg";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getT();
  const title = tr("Nori wholesale, Brisbane: sushi seaweed sheets");
  const description = tr(
    "Wholesale nori for sushi shops and restaurants: full sheets and ready-cut sizes, by the packet or the carton, delivered across Brisbane and {area}.",
    { area: tr(SITE.serviceArea) },
  );
  const alternates = await languageAlternates("/nori");
  return { title, description, alternates, openGraph: await shareCard({ title: `${title} · ${SITE.name}`, description, url: alternates.canonical }) };
}

export default async function NoriPage() {
  const [{ viewer, shopper }, tr, url, db] = await Promise.all([getShopper(), getT(), pageUrl(), getDb()]);
  const [english, chinese, sushi] = await Promise.all([
    listCatalog(db, shopper, { q: "nori" }),
    listCatalog(db, shopper, { q: "海苔" }),
    listCatalog(db, shopper, { q: "sushi", inStockFirst: true, limit: 24 }),
  ]);
  // Longest sheet first; anything whose name gives no length goes last.
  const nori = [...new Map([...english, ...chinese].filter((p) => isNori(p.name)).map((p) => [p.id, p])).values()]
    .map((p) => ({ p, cm: sheetCm(p.name) }))
    .sort((a, b) => (b.cm ?? 0) - (a.cm ?? 0));
  const alongside = sushi.filter((p) => p.hasImage && p.stock > 0 && !isNori(p.name)).slice(0, 4);
  const canOrder = !!viewer || nori.some(({ p }) => p.priceCents !== null);

  const main = "inline-flex h-12 items-center rounded-md bg-leaf-900 px-6 text-sm font-semibold text-white transition-colors hover:bg-leaf-800";
  const second = "inline-flex h-12 items-center rounded-md px-6 text-sm font-semibold text-leaf-950 ring-1 ring-leaf-950/20 transition-colors ring-inset hover:bg-leaf-50 hover:ring-leaf-950/35";
  const h2 = "font-display text-2xl font-semibold tracking-tight sm:text-3xl";

  return (
    <main>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: tr("Home"), item: url("/") },
                { "@type": "ListItem", position: 2, name: tr("Nori"), item: url("/nori") },
              ],
            },
            {
              "@type": "ItemList",
              name: tr("Nori"),
              itemListElement: nori.map(({ p }, i) => ({ "@type": "ListItem", position: i + 1, name: p.name, url: url(`/products/${encodeURIComponent(p.sku)}`) })),
            },
          ],
        }}
      />

      <section className="border-b border-leaf-950/10 bg-white">
        <div className="mx-auto grid max-w-6xl items-center gap-x-14 gap-y-10 px-4 py-10 sm:px-6 sm:py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:py-16">
          <div>
            <h1 className="max-w-[16ch] break-keep font-display text-[2.25rem] leading-[1.04] font-semibold tracking-[-0.03em] text-balance text-leaf-950 sm:text-[3.1rem]">
              {tr("Wholesale nori for sushi shops and restaurants.")}
            </h1>
            <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-relaxed text-leaf-900/70">
              {tr("Full sheets and ready-cut sizes, by the packet or the carton, delivered across Brisbane and {area} by our own drivers.", { area: tr(SITE.serviceArea) })}
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {canOrder ? (
                <a href="#sizes" className={main}>
                  {tr("Order nori")}
                </a>
              ) : (
                <>
                  <a href="#ask" className={main}>
                    {tr("Ask for a nori price")}
                  </a>
                  <Link href="/register" className={second}>
                    {tr("Open a trade account")}
                  </Link>
                </>
              )}
            </div>
          </div>
          <Image src={SHEET} alt={tr("A full sheet of nori")} width={604} height={572} priority className="w-full max-w-[26rem] max-lg:max-w-[17rem]" />
        </div>
      </section>

      {nori.length > 0 && (
        <section id="sizes" className="mx-auto max-w-6xl scroll-mt-28 px-4 pt-12 sm:px-6 sm:pt-16">
          <h2 className={h2}>{tr("Choose your sheet size")}</h2>
          <p className="mt-2 text-leaf-900/70">{tr("Shown to scale, so you can see how the cuts compare with a full sheet.")}</p>
          <ul className="mt-8 grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
            {nori.map(({ p, cm }) => (
              <Size key={p.id} p={p} cm={cm} signedIn={!!viewer} tr={tr} />
            ))}
          </ul>
        </section>
      )}

      {alongside.length > 0 && (
        <section className="mx-auto max-w-6xl px-4 pt-14 sm:px-6 sm:pt-16">
          <h2 className="border-b border-leaf-950/15 pb-3 font-display text-xl font-semibold tracking-tight sm:text-2xl">{tr("Also for sushi")}</h2>
          <div className={cx("mt-4 sm:mt-6", SHELF)}>
            {alongside.map((p) => (
              <ProductCard key={p.id} p={p} signedIn={!!viewer} />
            ))}
          </div>
        </section>
      )}

      <div className="mx-auto max-w-6xl px-4 pb-14 sm:px-6">
        <OrderingFacts category="Nori" ask="#ask" />
      </div>

      <section id="ask" className="scroll-mt-28 border-t border-leaf-950/10 bg-sand/60">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.3fr] lg:py-20">
          <div>
            <h2 className={cx(h2, "text-balance")}>{tr("Ask for a nori price")}</h2>
            <p className="mt-4 max-w-md leading-relaxed text-leaf-900/75">
              {tr("Tell us which size you use and how much you go through in a week. We reply within one business day.")}
            </p>
            <p className="mt-4 max-w-md leading-relaxed text-leaf-900/75">
              {tr("Outside {area}? Tell us your suburb and how many cartons you need, and we'll let you know if we can get it to you.", { area: tr(SITE.serviceArea) })}
            </p>
          </div>
          <ContactForm topic="Nori" placeholder={tr("e.g. We're a sushi shop using about 10 packets of full size nori a week.")} />
        </div>
      </section>
    </main>
  );
}

/** One size: its sheet to scale with the length under it, what it's for, and its price and ordering. */
function Size({ p, cm, signedIn, tr }: { p: CatalogItem; cm: number | null; signedIn: boolean; tr: (text: string, vars?: Record<string, string | number>) => string }) {
  const href = `/products/${encodeURIComponent(p.sku)}`;
  return (
    <li className="flex flex-col">
      <Link href={href} className="block overflow-hidden rounded-xl" tabIndex={-1} aria-hidden>
        {cm ? (
          <div className="flex aspect-[5/4] flex-col items-center justify-center bg-[#f1ebdf]">
            <div className="w-[62%]">
              {/* The same picture each time, cut off at this size's length. */}
              <div className="mx-auto" style={{ width: `${Math.min(100, (cm / FULL_SHEET_CM) * 100)}%` }}>
                <div className="relative overflow-hidden" style={{ aspectRatio: `${604 * Math.min(1, cm / FULL_SHEET_CM)} / 572` }}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- sized by its height, which next/image can't do */}
                  <img src={SHEET} alt="" className="absolute top-0 left-0 h-full w-auto max-w-none mix-blend-multiply" />
                </div>
                <div className="mt-3 h-2 border-x border-b border-leaf-950/45" />
                <p className="mt-1.5 text-center text-xs font-semibold whitespace-nowrap text-leaf-950/80 tabular-nums">{cm} cm</p>
              </div>
            </div>
          </div>
        ) : (
          <ProductImage p={p} className="aspect-[5/4]" />
        )}
      </Link>
      <h3 className="mt-4 font-display text-xl font-semibold tracking-tight">
        <Link href={href} className="underline-offset-4 hover:underline">
          {cm ? tr(cm >= FULL_SHEET_CM ? "Full sheet, {cm} cm" : "{cm} cm cut", { cm }) : p.name}
        </Link>
      </h3>
      {cm && <p className="mt-1.5 text-sm leading-relaxed text-leaf-900/70">{tr(sheetUse(cm))}</p>}
      <p className="mt-2 text-xs text-leaf-900/55">
        {p.packSize && (
          <>
            <Pack>{p.packSize}</Pack> ·{" "}
          </>
        )}
        <span className="font-mono">{p.sku}</span>
      </p>
      <div className="mt-auto pt-4">
        <div className="flex items-end justify-between gap-3">
          {p.priceCents === null && !signedIn ? (
            <a href="#ask" className="text-sm font-semibold text-leaf-800 underline decoration-leaf-800/30 underline-offset-2 hover:decoration-leaf-800">
              {tr("Ask for a price")}
            </a>
          ) : (
            <Price p={p} signedIn={signedIn} />
          )}
          <StockLabel stock={p.stock} />
        </div>
        {p.priceCents !== null && !p.staffView && (
          <div className="mt-3">
            <AddToCart productId={p.id} minQty={p.minQty} stock={p.stock} packSize={p.packSize} unit={p.unit} />
          </div>
        )}
      </div>
    </li>
  );
}
