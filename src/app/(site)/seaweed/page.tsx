import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import Link from "@/components/link";
import { getDb } from "@/lib/db";
import { getT, languageAlternates, pageUrl } from "@/lib/i18n/server";
import { getSettings } from "@/lib/planning";
import { listCatalog } from "@/lib/shop";
import { Contact } from "../sections";
import { shareCard } from "../share-card";
import { ProductCard } from "../shop-ui";
import { getShopper } from "../shopper";
import { SITE, siteInfo } from "../site-info";
import { isNori, isSeaweed } from "./cuts";
import { NoriCutter, SheetCalculator } from "./nori-tools";

/**
 * The page for nori, the line we lead with (/seaweed, /zh/seaweed). The products are whatever the
 * shop sells with "nori", "seaweed", "海苔" or "紫菜" in the name or category, so a new one added
 * in the back office turns up here by itself.
 */

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getT();
  const title = tr("Nori seaweed wholesale, Brisbane");
  const description = tr("Nori for sushi bars, Japanese and Korean kitchens and takeaway shops, delivered across Brisbane and {area}. See how a sheet cuts for each dish and work out what you need each week.", {
    area: tr(SITE.serviceArea),
  });
  const alternates = await languageAlternates("/seaweed");
  return { title, description, alternates, openGraph: await shareCard({ title: `${title} · ${SITE.name}`, description, url: alternates.canonical }) };
}

const CHECKS = [
  { title: "Hold it to the light", text: "Look for an even, dark sheet. Holes and thin patches are where a roll splits." },
  { title: "Fold a corner", text: "Crisp nori snaps. If it bends, it has taken in moisture." },
  { title: "Find the rough side", text: "Rice goes on the rough side, so the smooth, shiny side faces out." },
];

const KEEPING = [
  { title: "Close the pack after every use", text: "Press the air out and leave the drying sachet inside." },
  { title: "Keep it cool, dry and dark", text: "Away from the rice cooker, the dishwasher and the sun." },
  { title: "Soft sheets can come back", text: "Pass them over a low, dry heat for a few seconds and use them straight away." },
];

export default async function SeaweedPage() {
  const [{ viewer, shopper }, db, tr, url] = await Promise.all([getShopper(), getDb(), getT(), pageUrl()]);
  const [settings, ...found] = await Promise.all([
    getSettings(db),
    ...["nori", "seaweed", "海苔", "紫菜"].map((q) => listCatalog(db, shopper, { q, inStockFirst: true })),
  ]);
  // One of each; the search also reads descriptions, so what only mentions nori is left out.
  const items = [...new Map(found.flat().filter(isSeaweed).map((p) => [p.id, p])).values()].sort(
    // Nori before other seaweed (salad), and what's in stock first.
    (a, b) => Number(isNori(b)) - Number(isNori(a)) || Number(b.stock > 0) - Number(a.stock > 0),
  );
  const sold = items.map(({ sku, name, stock }) => ({ sku, name, stock }));
  const h2 = "font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl";

  return (
    <main>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: tr("Home"), item: url("/") },
            { "@type": "ListItem", position: 2, name: tr("Nori"), item: url("/seaweed") },
          ],
        }}
      />

      <section className="border-b border-leaf-950/10 bg-white">
        <div className="mx-auto grid max-w-6xl items-center gap-x-14 gap-y-10 px-4 py-10 sm:px-6 sm:py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)]">
          <div>
            <h1 className="max-w-[14ch] font-display text-[2.5rem] leading-[1.04] font-semibold tracking-[-0.03em] text-balance sm:text-[3.4rem]">{tr("Nori, cut for what you serve")}</h1>
            <p className="mt-5 max-w-[30rem] text-[1.0625rem] leading-relaxed text-leaf-900/70">
              {tr("For sushi bars, Japanese and Korean kitchens and takeaway shops. Order it with your packaging and it comes on the same delivery.")}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href="#products" className="inline-flex h-12 items-center rounded-md bg-leaf-900 px-6 text-sm font-semibold text-white transition-colors hover:bg-leaf-800">
                {tr("See our nori")}
              </a>
              <a href="#contact" className="inline-flex h-12 items-center rounded-md px-6 text-sm font-semibold ring-1 ring-leaf-950/20 transition-colors ring-inset hover:bg-leaf-50 hover:ring-leaf-950/35">
                {tr("Ask for a price list")}
              </a>
            </div>
          </div>
          <NoriCutter products={sold} />
        </div>
      </section>

      <section id="products" className="mx-auto max-w-6xl scroll-mt-28 px-4 py-12 sm:px-6 sm:py-16">
        <h2 className={h2}>{tr("Nori and seaweed in our range")}</h2>
        {items.length ? (
          <div className="mt-6 grid grid-cols-2 gap-x-3 gap-y-4 sm:gap-x-4 sm:gap-y-9 lg:grid-cols-4 lg:gap-x-6">
            {items.map((p) => (
              <ProductCard key={p.id} p={p} signedIn={!!viewer} morph />
            ))}
          </div>
        ) : (
          <p className="mt-4 max-w-xl leading-relaxed text-leaf-900/75">
            {tr("Our nori isn't listed online yet.")}{" "}
            <a href="#contact" className="font-semibold text-leaf-800 underline underline-offset-2">
              {tr("Tell us what you use and we'll send you a price.")}
            </a>
          </p>
        )}
        {!viewer && items.length > 0 && (
          <p className="mt-8 text-sm text-leaf-900/70">
            {tr("Prices are set for each account.")}{" "}
            <Link href="/register" className="font-semibold text-leaf-800 underline underline-offset-2">
              {tr("Open a trade account")}
            </Link>
          </p>
        )}
      </section>

      <section className="border-y border-leaf-950/10 bg-leaf-100/60">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
          <h2 className={h2}>{tr("How much nori do you need?")}</h2>
          <div className="mt-7">
            <SheetCalculator products={sold} />
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl gap-x-16 gap-y-12 px-4 py-12 sm:px-6 sm:py-16 md:grid-cols-2">
        {[
          { title: "How to check a sheet", list: CHECKS },
          { title: "How to keep it crisp", list: KEEPING },
        ].map(({ title, list }) => (
          <div key={title}>
            <h2 className={h2}>{tr(title)}</h2>
            <dl className="mt-6 space-y-5">
              {list.map((x) => (
                <div key={x.title}>
                  <dt className="font-semibold">{tr(x.title)}</dt>
                  <dd className="mt-1 max-w-[26rem] leading-relaxed text-leaf-900/75">{tr(x.text)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </section>

      <Contact site={siteInfo(settings)} />
    </main>
  );
}
