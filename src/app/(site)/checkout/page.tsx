import { asc, eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { translatedTitle } from "@/lib/i18n/server";
import Link from "@/components/link";
import { redirect } from "next/navigation";
import { getCurrentCustomer } from "@/lib/auth/dal";
import { creditBalance } from "@/lib/credit";
import { loginOf } from "@/lib/customer-account";
import { firstOrderOfferFor } from "@/lib/first-order-offer";
import { getDb } from "@/lib/db";
import { customerAddresses } from "@/lib/db/schema";
import { isHeld } from "@/lib/holds";
import { getSettings } from "@/lib/planning";
import { allowedMethods, canSeePrices, getCart, openBalance, pickupAddress, quote } from "@/lib/shop";
import { siteInfo } from "../site-info";
import { stripeEmbedded, stripeEnabled } from "@/lib/stripe";
import { CheckoutForm } from "./checkout-form";
import { T } from "@/components/i18n";

export const generateMetadata = translatedTitle("Checkout");

export default async function CheckoutPage() {
  const viewer = await getCurrentCustomer();
  if (!viewer) redirect("/login?next=%2Fcart");
  const { customer: c, user } = viewer;
  const db = await getDb();
  const [lines, s, addresses, balance, storeCredit, login] = await Promise.all([
    getCart(db, c),
    getSettings(db),
    db.select().from(customerAddresses).where(eq(customerAddresses.customerId, c.id)).orderBy(asc(customerAddresses.createdAt)),
    openBalance(db, c.id),
    creditBalance(db, c.id),
    // Staff ordering from the customer's account: it's still the customer who receives it.
    user.actingFor ? loginOf(db, c.id) : undefined,
  ]);
  if (!lines.length || lines.some((l) => l.issue) || !canSeePrices(c) || isHeld(c)) redirect("/cart");
  const q = quote(lines, s);
  if (q.belowMinimum) redirect("/cart");
  // The offer depends on the subtotal only; the form caps it at whichever total applies.
  const offerCents = await firstOrderOfferFor(db, c, q.subtotalCents);
  // Collecting from the warehouse instead: the same order without a delivery fee.
  const collectAt = pickupAddress(s);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <Link href="/cart" className="inline-flex items-center gap-1.5 text-sm text-leaf-900/55 transition-colors hover:text-leaf-950">
        <ArrowLeft className="size-4" /> <T>{"Back to cart"}</T>
      </Link>
      <h1 className="mt-3 font-display text-[28px] font-semibold tracking-tight sm:text-4xl">
        <T>{"Checkout"}</T>
      </h1>
      <CheckoutForm
        idempotencyKey={crypto.randomUUID()}
        shop={{ id: c.id, name: c.name, code: c.code, several: user.shops.length > 1 || !!user.actingFor }}
        lines={lines.map((l) => ({
          id: l.id,
          name: l.name,
          sku: l.sku,
          qty: l.qty,
          unit: l.byCarton ? "carton" : l.unit,
          units: l.byCarton ? `${l.units} ${l.unit}` : null,
          lineCents: l.lineCents,
          photo: { id: l.id, name: l.name, category: l.category, hasImage: l.hasImage, imageAt: new Date(l.imageAt).toISOString() },
        }))}
        quote={q}
        pickup={collectAt ? { address: collectAt, hours: siteInfo(s).hours, quote: quote(lines, s, { pickup: true }) } : null}
        cardKey={stripeEmbedded() ? process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY! : null}
        methods={allowedMethods(c, stripeEnabled())}
        terms={c.paymentTerms}
        mustPayFirst={c.mustPayFirst}
        creditLeftCents={c.creditLimitCents === null ? null : c.creditLimitCents - balance}
        storeCreditCents={Math.round(storeCredit * 100)}
        offerCents={offerCents}
        bankDetails={s.bankDetails}
        addresses={addresses.map((a) => ({ id: a.id, label: a.label, recipient: a.recipient, phone: a.phone, address: a.address, instructions: a.instructions }))}
        defaults={{ recipient: user.actingFor ? (login?.name ?? c.contactName ?? c.name) : user.name, phone: c.phone ?? "", address: c.address ?? "" }}
      />
    </main>
  );
}
