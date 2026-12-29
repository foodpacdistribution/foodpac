import { and, asc, eq, sql } from "drizzle-orm";
import { ArrowLeft, Clock, LockKeyhole } from "lucide-react";
import { translatedTitle } from "@/lib/i18n/server";
import { redirect } from "next/navigation";
import Link from "@/components/link";
import { T, Tx } from "@/components/i18n";
import { getCurrentCustomer } from "@/lib/auth/dal";
import { prettyDate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { products, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { amountDue, aud } from "@/lib/money";
import { stripeEmbedded } from "@/lib/stripe";
import { ProductImage } from "../../shop-ui";
import { EmbeddedPayment } from "./embedded-payment";

export const generateMetadata = translatedTitle("Payment", { robots: { index: false } });

/** Paying a card order by card, on our own page (Stripe's embedded Checkout), with the order beside it. */
export default async function PayPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const sp = await searchParams;
  const viewer = await getCurrentCustomer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(`/checkout/pay?order=${sp.order ?? ""}`)}`);
  if (!sp.order || !/^[0-9a-f-]{36}$/i.test(sp.order)) redirect("/portal/orders");
  const db = await getDb();
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, sp.order), eq(salesOrders.customerId, viewer.customer.id)))
    .limit(1);
  if (!so) redirect("/portal/orders");
  // Already paid, cancelled, not a card order, or the on-page form is off: the order page says where it stands.
  if (so.status !== "pending" || so.paymentMethod !== "card" || so.paymentStatus === "paid" || !stripeEmbedded()) redirect(`/checkout/done?order=${so.id}`);

  const items = await db
    .select({
      id: salesOrderItems.id,
      name: salesOrderItems.name,
      qty: salesOrderItems.qty,
      unit: salesOrderItems.unit,
      per: salesOrderItems.perCarton,
      lineCents: salesOrderItems.lineCents,
      productId: products.id,
      category: products.category,
      hasImage: sql<boolean>`${products.image} is not null`,
      imageAt: products.imageAt,
    })
    .from(salesOrderItems)
    .leftJoin(products, eq(products.id, salesOrderItems.productId))
    .where(eq(salesOrderItems.salesOrderId, so.id))
    .orderBy(asc(salesOrderItems.id));
  const toPay = amountDue(so);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <Link href={`/portal/orders/${so.id}`} className="inline-flex items-center gap-1.5 text-sm text-leaf-900/55 transition-colors hover:text-leaf-950">
        <ArrowLeft className="size-4" /> <T>{"View order"}</T>
      </Link>
      <h1 className="mt-3 font-display text-[28px] font-semibold tracking-tight sm:text-4xl">
        <T>{"Payment"}</T>
      </h1>
      <p className="mt-1 text-sm text-leaf-900/60">
        <T>{"Order"}</T> <span className="font-semibold text-leaf-950">{so.number}</span> {" "}<T>{"· delivery"}</T>{" "}
        <Tx>{prettyDate(so.deliveryDate)}</Tx>
      </p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_360px] lg:gap-10">
        <section className="min-w-0">
          <EmbeddedPayment orderId={so.id} publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!} />
          <p className="mt-3 flex items-start gap-2 text-xs text-leaf-900/55">
            <LockKeyhole className="mt-px size-3.5 shrink-0" />
            <T>{"Card details go straight to Stripe over an encrypted connection. We never see or store them."}</T>
          </p>
          <p className="mt-1.5 flex items-start gap-2 text-xs text-leaf-900/55">
            <Clock className="mt-px size-3.5 shrink-0" />
            <T>{"Your items are held for 30 minutes while you pay."}</T>
          </p>
        </section>

        <aside className="h-fit rounded-2xl bg-white/70 p-6 ring-1 ring-leaf-950/8 lg:sticky lg:top-[calc(8rem+var(--strip,0px))] max-lg:-order-1">
          <h2 className="font-display text-lg font-semibold tracking-tight">
            <T>{"Order summary"}</T>
          </h2>
          <ul className="mt-4 space-y-3.5">
            {items.map((l) => {
              const cartons = l.per ? l.qty / l.per : null;
              return (
                <li key={l.id} className="flex items-center gap-3.5 text-sm">
                  <span className="relative shrink-0">
                    <span className="block overflow-hidden rounded-lg">
                      <ProductImage
                        p={{ id: l.productId ?? l.id, name: l.name, category: l.category ?? "Other", hasImage: !!l.productId && l.hasImage, imageAt: l.imageAt ?? new Date(0) }}
                        sizes="48px"
                        className="size-12"
                      />
                    </span>
                    <span className="absolute -top-1.5 -right-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-leaf-950 px-1 text-[11px] font-semibold text-white tabular-nums">{cartons ?? l.qty}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 leading-snug">{l.name}</span>
                    <span className="text-xs text-leaf-900/50">
                      {cartons !== null ? (
                        <T vars={{ n: cartons, units: l.qty, unit: l.unit }}>{"{n} × carton ({units} {unit})"}</T>
                      ) : (
                        <>
                          {l.qty} × <Tx>{l.unit}</Tx>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">{aud(l.lineCents)}</span>
                </li>
              );
            })}
          </ul>
          <dl className="mt-5 space-y-2 border-t border-leaf-950/10 pt-4 text-sm text-leaf-900/70">
            <Row label={<T>{"Subtotal (ex GST)"}</T>} value={aud(so.subtotalCents)} />
            {so.discountCents > 0 && <Row label={<T vars={{ code: so.promoCode ?? "" }}>{"Promo code {code}"}</T>} value={`−${aud(so.discountCents)}`} />}
            <Row label={<T>{"Delivery"}</T>} value={so.deliveryFeeCents ? aud(so.deliveryFeeCents) : <T>{"Free"}</T>} />
            <Row label={<T>{"GST"}</T>} value={aud(so.gstCents)} />
            {so.creditAppliedCents > 0 && <Row label={<T>{"Store credit"}</T>} value={`−${aud(so.creditAppliedCents)}`} />}
            <div className="flex items-baseline justify-between border-t border-leaf-950/10 pt-3 text-leaf-950">
              <dt className="font-semibold">
                <T>{"To pay"}</T>
              </dt>
              <dd className="font-display text-2xl font-semibold tabular-nums">{aud(toPay)}</dd>
            </div>
          </dl>
        </aside>
      </div>
    </main>
  );
}

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
