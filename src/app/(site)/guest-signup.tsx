import Link from "@/components/link";
import { getDb } from "@/lib/db";
import { getLocale, getT } from "@/lib/i18n/server";
import { aud } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { formatMinutesClock } from "@/lib/time";
import { SITE } from "./content";
import { weekdays } from "./weekdays";

// For visitors without an account, on the product lists: where an ad or a search result lands
// them. Prices need an account, so the lists say how to get one and what they'd be getting.

/** One line above the products. */
export async function GuestSignup() {
  const tr = await getT();
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg bg-leaf-900 px-4 py-3.5 text-white sm:px-5">
      <p className="min-w-0 flex-1 basis-52 text-sm leading-snug">
        <span className="font-semibold">{tr("New to Foodpac?")}</span>{" "}
        <span className="text-white/80">{tr("Trade accounts are free. Once yours is approved, you'll see your prices and can order online.")}</span>
      </p>
      <Link href="/register" className="inline-flex h-11 shrink-0 items-center rounded-md bg-tomato px-5 text-sm font-semibold text-white transition-colors hover:bg-tomato-dark">
        {tr("Open a trade account")}
      </Link>
    </div>
  );
}

/** Below the products: where and when we deliver and what it costs, all from Settings. */
export async function OrderingFacts({ category, ask = "/#contact" }: { category?: string; /** Where "Ask for a price list" goes: a page with a form of its own keeps them there. */ ask?: string }) {
  const [tr, locale, db] = await Promise.all([getT(), getLocale(), getDb()]);
  const s = await getSettings(db);
  const area = tr(SITE.serviceArea);
  const free =
    s.deliveryFeeCents <= 0
      ? tr("Delivery is free.")
      : s.freeDeliveryOverCents > 0
        ? tr("Delivery is free on orders over {free}; smaller orders have a {fee} delivery fee.", { free: aud(s.freeDeliveryOverCents), fee: aud(s.deliveryFeeCents) })
        : tr("Delivery costs {fee} per order.", { fee: aud(s.deliveryFeeCents) });
  const minimum = s.minOrderCents > 0 ? tr("The minimum order is {min}.", { min: aud(s.minOrderCents) }) : tr("There is no minimum order.");
  const link = "font-semibold text-leaf-800 underline decoration-leaf-800/30 underline-offset-2 hover:decoration-leaf-800";
  return (
    <section className="mt-12 border-t border-leaf-950/15 pt-8">
      <h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
        {category ? tr("{name} delivered across Brisbane", { name: tr(category) }) : tr("Food packaging delivered across Brisbane")}
      </h2>
      <ul className="mt-4 max-w-2xl list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-leaf-900/80">
        <li>{tr("For cafés, restaurants, takeaway shops, bakeries and caterers, at your own trade prices.")}</li>
        <li>{tr("Our own drivers deliver {days} across Brisbane and {area}.", { days: weekdays(s.deliveryDays, locale, tr), area })}</li>
        <li>{tr("Orders placed by {cutoff} on a delivery day go out the same day; later orders go on the next delivery day.", { cutoff: formatMinutesClock(s.orderCutoffMin) })}</li>
        <li>
          {free} {minimum}
        </li>
      </ul>
      <p className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <Link href="/register" className={link}>
          {tr("Open a trade account")}
        </Link>
        <Link href="/delivery" className={link}>
          {tr("See the suburbs we deliver to")}
        </Link>
        <Link href={ask} className={link}>
          {tr("Ask for a price list")}
        </Link>
      </p>
    </section>
  );
}
