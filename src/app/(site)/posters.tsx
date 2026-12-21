import { ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "@/components/link";
import { cx } from "@/components/ui";
import { T } from "@/components/i18n";
import { posterImageUrl } from "@/lib/poster-image";
import type { PosterRow } from "@/lib/posters";
import { type CategoryCount, categoryHref, HERO, linksToStock, SITE, stockedCategories } from "./content";
import { ProductCount, ProductImage } from "./shop-ui";

type Photo = { id: string; sku: string; name: string; category: string; imageAt: Date; hasImage: boolean };

/**
 * The top of the home page: what we sell and to whom, the two ways in, three plain facts, and
 * the products themselves on the right (on phones, a row of three under the words).
 */
export function WelcomeHero({ first, signedIn, counts, photos }: { first: boolean; signedIn: boolean; counts: CategoryCount[]; photos: Photo[] }) {
  const Heading = first ? "h1" : "h2";
  const secondary = signedIn ? HERO.secondary.customer : HERO.secondary.guest;
  const ranges = stockedCategories(counts);
  const total = counts.reduce((t, c) => t + c.n, 0);
  // A small number ("1 product") reads as an empty shop; the count only shows once it says something.
  const facts = [
    total >= 20 && ranges.length >= 2
      ? { title: <ProductCount n={total} />, text: <T vars={{ n: ranges.length }}>{"Across {n} ranges"}</T> }
      : { title: <T>{"Order online"}</T>, text: <T>{"Any time, at your trade prices"}</T> },
    { title: <T>{"Weekday delivery runs"}</T>, text: <T>{SITE.serviceArea}</T> },
    { title: <T>{"Proof on every drop"}</T>, text: <T>{"Photo and signature at the door"}</T> },
  ];
  const wall = photos.length >= 3 ? photos.slice(0, photos.length >= 6 ? 6 : 3) : [];

  return (
    <section className="border-b border-leaf-950/10 bg-white">
      <div className="mx-auto grid max-w-6xl items-center gap-x-14 gap-y-9 px-4 pt-10 pb-10 sm:px-6 sm:pt-14 sm:pb-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,29rem)] lg:pt-16 lg:pb-16">
        <div>
          <Heading className="max-w-[21ch] font-display text-[2.25rem] leading-[1.04] font-semibold tracking-[-0.03em] text-balance text-leaf-950 sm:text-[3.1rem]">
            <T>{HERO.title}</T>
          </Heading>
          <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-relaxed text-leaf-900/70">
            <T>{HERO.text}</T>
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href={HERO.cta.href} className="inline-flex h-12 items-center rounded-md bg-leaf-900 px-6 text-sm font-semibold text-white transition-colors hover:bg-leaf-800">
              <T>{HERO.cta.label}</T>
            </Link>
            {linksToStock(secondary.href, counts) && (
              <Link
                href={secondary.href}
                className="inline-flex h-12 items-center rounded-md px-6 text-sm font-semibold text-leaf-950 ring-1 ring-leaf-950/20 transition-colors ring-inset hover:bg-leaf-50 hover:ring-leaf-950/35"
              >
                <T>{secondary.label}</T>
              </Link>
            )}
          </div>
          <ul className="mt-10 grid max-w-xl grid-cols-3 gap-4 border-t border-leaf-950/10 pt-5 max-sm:grid-cols-1 max-sm:gap-2.5">
            {facts.map(({ title, text }, i) => (
              <li key={i} className="leading-tight max-sm:flex max-sm:items-baseline max-sm:gap-2">
                <span className="block text-sm font-semibold text-leaf-950">{title}</span>
                <span className="mt-1 block text-xs text-leaf-900/55 max-sm:mt-0">{text}</span>
              </li>
            ))}
          </ul>
        </div>

        {wall.length ? (
          <ul className="hero-wall grid grid-cols-3 gap-2.5 sm:gap-3">
            {wall.map((p, i) => (
              <li key={p.id} className={cx(i >= 3 && "max-lg:hidden")}>
                <Link href={`/products/${encodeURIComponent(p.sku)}`} title={p.name} className="group block overflow-hidden rounded-lg">
                  <ProductImage p={p} sizes="(min-width: 1024px) 150px, 30vw" eager={i < 3} className="aspect-square" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <RangeIndex counts={counts} />
        )}
      </div>
    </section>
  );
}

/** Without enough product photos: the ranges on sale with how many products each has, as a ruled list. */
function RangeIndex({ counts }: { counts: CategoryCount[] }) {
  return (
    <ul className="border-t border-leaf-950/15 max-lg:hidden">
      {stockedCategories(counts).map(({ title }) => (
        <li key={title} className="border-b border-leaf-950/15">
          <Link href={categoryHref(title)} className="group flex items-baseline justify-between gap-4 py-3 text-leaf-950">
            <span className="font-display text-lg font-medium group-hover:underline group-hover:underline-offset-4">
              <T>{title}</T>
            </span>
            <span className="text-sm text-leaf-900/50 tabular-nums">
              <ProductCount n={counts.find((c) => c.name === title)?.n ?? 0} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const FOCUS = { left: "object-left", center: "object-center", right: "object-right" } as const;

/**
 * A poster uploaded in the back office. With a headline, its words sit over the picture (with a
 * dark fade for legibility); without one, the picture is the poster and the whole of it is the link.
 * A picture-only poster is shown whole over a blurred copy of itself, so words designed into it are
 * never cut off; on phones its upright phone picture is used instead when there is one.
 */
export function UploadedPosterSlide({ poster: p, first }: { poster: PosterRow; first: boolean }) {
  const Heading = first ? "h1" : "h2";
  const external = /^https?:\/\//.test(p.href);
  const wordsOver = !!p.headline;
  const desktop = posterImageUrl(p);
  const alt = wordsOver ? "" : p.name;
  // A designed poster (words in the picture) is never cropped: it's shown whole, any gap filled by a blurred copy.
  const whole = !wordsOver;

  const pictures = (
    <div className="hero-bg absolute inset-0">
      {whole && (
        <Image src={desktop} alt="" aria-hidden fill sizes="50vw" className={cx("scale-110 object-cover opacity-60 blur-2xl", p.hasMobileImage && "max-md:hidden")} />
      )}
      <Image
        src={desktop}
        alt={alt}
        fill
        priority={first}
        sizes="100vw"
        className={cx(whole ? "object-contain" : "object-cover", FOCUS[p.focus], p.hasMobileImage && "max-md:hidden")}
      />
      {p.hasMobileImage && <Image src={posterImageUrl(p, "mobile")} alt={alt} fill priority={first} sizes="100vw" className="object-cover md:hidden" />}
    </div>
  );
  const box = cx(
    "relative block h-full w-full overflow-hidden bg-leaf-950 lg:aspect-[3/1] lg:min-h-[460px]",
    p.hasMobileImage ? "aspect-[4/5] md:aspect-auto md:min-h-[400px]" : "min-h-[300px] md:min-h-[400px]",
  );

  if (!wordsOver) {
    const inner = (
      <>
        {pictures}
        {first && <h1 className="sr-only">{p.name}</h1>}
      </>
    );
    if (!p.href) return <div className={box}>{inner}</div>;
    return external ? (
      <a href={p.href} rel="noopener" className={box}>
        {inner}
      </a>
    ) : (
      <Link href={p.href} className={box}>
        {inner}
      </Link>
    );
  }

  return (
    <div className={box}>
      {pictures}
      <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/0 md:bg-gradient-to-r md:from-black/80 md:via-black/40" />
      <div className="relative mx-auto flex h-full max-w-6xl items-end px-4 pt-12 pb-20 sm:px-6 md:items-center lg:pt-14 lg:pb-24">
        <div className="hero-copy max-w-xl">
          {p.eyebrow && <p className="text-sm font-medium text-white/70">{p.eyebrow}</p>}
          <Heading className="mt-3 font-display text-3xl leading-[1.06] font-semibold tracking-[-0.025em] text-balance text-white sm:text-[2.9rem]">{p.headline}</Heading>
          {p.text && <p className="mt-4 max-w-lg text-cream/80">{p.text}</p>}
          {p.href && (
            <div className="mt-7">
              <PosterButton href={p.href} external={external}>
                {p.buttonLabel || <T>{"Shop now"}</T>}
              </PosterButton>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PosterButton({ href, external, children }: { href: string; external: boolean; children: React.ReactNode }) {
  const cls =
    "group/cta inline-flex h-12 items-center gap-2 rounded-md bg-tomato px-6 text-sm font-semibold text-white transition-colors hover:bg-tomato-dark";
  const inner = (
    <>
      {children}
      <ArrowRight className="size-4 transition-transform group-hover/cta:translate-x-0.5" />
    </>
  );
  return external ? (
    <a href={href} rel="noopener" className={cls}>
      {inner}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  );
}
