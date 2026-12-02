import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/json-ld";
import { getDb } from "@/lib/db";
import { listCategories } from "@/lib/shop";
import { CATEGORIES, categoryHref, categoryInfo, categorySlug, SITE } from "../../../content";
import ProductsPage from "../../products/page";
import { getT, languageAlternates, pageUrl } from "@/lib/i18n/server";
import { shareCard } from "../../../share-card";

// Each category has its own address, title and description, which is what search engines list
// (and pick sitelinks from). Filters and sorting still go through /products.

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; sort?: string; stock?: string }> };

/** The standard ranges in the menu always exist (even before they have products), plus any category products use. */
async function categoryFor(raw: string) {
  // A slug in Chinese may arrive still percent-encoded.
  let slug = raw;
  try {
    slug = decodeURIComponent(raw);
  } catch {}
  const standard = CATEGORIES.find((c) => categorySlug(c.title) === slug);
  if (standard) return standard.title;
  const names = (await listCategories(await getDb())).map((c) => c.name);
  return names.find((n) => categorySlug(n) === slug) ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const name = await categoryFor((await params).slug);
  if (!name) return {};
  const tr = await getT();
  const blurb = categoryInfo(name).text ? tr(categoryInfo(name).text) : tr("{name} for cafés, restaurants and takeaway shops.", { name: tr(name) });
  const description = `${blurb} ${tr("Trade prices and delivery across Brisbane and {area} from {name}.", { area: tr(SITE.serviceArea), name: SITE.name })}`;
  // People looking for a supplier search with the city: "takeaway containers wholesale Brisbane".
  const title = tr("{name} wholesale, Brisbane", { name: tr(name) });
  const alternates = await languageAlternates(categoryHref(name));
  // A range with nothing on sale yet is an empty page: keep it out of search until it has products.
  const stocked = (await listCategories(await getDb())).some((c) => c.name === name && c.n > 0);
  return {
    title,
    description,
    alternates,
    openGraph: await shareCard({ title: `${title} · ${SITE.name}`, description, url: alternates.canonical }),
    ...(stocked ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const name = await categoryFor((await params).slug);
  if (!name) notFound();
  const [url, tr] = await Promise.all([pageUrl(), getT()]);
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: tr("Home"), item: url("/") },
            { "@type": "ListItem", position: 2, name: tr("Products"), item: url("/products") },
            { "@type": "ListItem", position: 3, name: tr(name), item: url(categoryHref(name)) },
          ],
        }}
      />
      <ProductsPage searchParams={searchParams.then((sp) => ({ ...sp, category: name }))} />
    </>
  );
}
