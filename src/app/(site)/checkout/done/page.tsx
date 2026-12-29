import { and, eq, isNull } from "drizzle-orm";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { translatedTitle } from "@/lib/i18n/server";
import Link from "@/components/link";
import { redirect } from "next/navigation";
import { getCurrentCustomer } from "@/lib/auth/dal";
import { prettyDate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { salesOrders } from "@/lib/db/schema";
import { aud } from "@/lib/money";
import { offerOtherShop } from "@/lib/other-shop";
import { confirmCardReturn } from "@/lib/payments";
import { T, Tx } from "@/components/i18n";
import { reportError } from "@/lib/report-error";
import { stripeEmbedded } from "@/lib/stripe";
import { getSettings } from "@/lib/planning";
import { customerChangeBlocker } from "@/lib/order-changes";
import { Conversion } from "../../google-ads";

export const generateMetadata = translatedTitle("Order placed");

export default async function DonePage({ searchParams }: { searchParams: Promise<{ order?: string; session_id?: string; cancelled?: string }> }) {
  const sp = await searchParams;
  const viewer = await getCurrentCustomer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(`/checkout/done?order=${sp.order ?? ""}`)}`);
  const db = await getDb();
  // Back from a bank's approval page with only the payment to go by (card fields on the checkout page).
  if (!sp.order && sp.session_id) {
    const [by] = await db
      .select({ id: salesOrders.id })
      .from(salesOrders)
      .where(and(eq(salesOrders.stripeSessionId, sp.session_id), eq(salesOrders.customerId, viewer.customer.id), isNull(salesOrders.backOrderOf)))
      .limit(1);
    sp.order = by?.id;
  }
  if (!sp.order || !/^[0-9a-f-]{36}$/i.test(sp.order)) redirect("/portal/orders");
  const standing = sp.session_id && (await confirmCardReturn(sp.order, sp.session_id).catch(async (e) => {
      console.error(e);
      await reportError(e, { area: "Card payment confirmation", detail: `Order ${sp.order} — check it was paid in Stripe.` });
      return null;
    }));
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(eq(salesOrders.id, sp.order))
    .limit(1);
  // Another of this owner's shops (they switched in another tab while paying).
  offerOtherShop(viewer.user, so?.customerId, `/checkout/done?order=${sp.order}`);
  if (!so || so.customerId !== viewer.customer.id) redirect("/portal/orders");

  const paidOrConfirmed = so.status === "confirmed";
  const waitingCard = so.paymentMethod === "card" && so.paymentStatus !== "paid" && so.status === "pending";
  // A customer who must pay first, paying by bank transfer: in, but waiting for the money.
  const waitingTransfer = so.paymentMethod === "bank_transfer" && so.status === "pending";
  // Came back without paying (from a bank, Alipay, Afterpay…): said so, with the way to try again.
  const unfinished = waitingCard && (!!sp.cancelled || standing === "open" || standing === "expired");
  // Just placed and not paid yet: they can still add what they forgot, until midnight.
  const canChange = !customerChangeBlocker(so, false, (await getSettings(db)).timezone);
  const Icon = paidOrConfirmed ? CheckCircle2 : (waitingCard && !unfinished) || waitingTransfer ? Clock : XCircle;

  return (
    <main className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
      {/* An order counts for Google Ads once it's in: confirmed (paid by card, or on account) or waiting for a bank transfer. Goods value after any promotion code, before GST. */}
      {(paidOrConfirmed || waitingTransfer) && <Conversion kind="order" value={(so.subtotalCents - so.discountCents) / 100} transactionId={so.number} />}
      <Icon className={`mx-auto size-14 ${paidOrConfirmed ? "animate-check text-leaf-600" : (waitingCard && !unfinished) || waitingTransfer ? "text-amber-500" : "text-red-500"}`} />
      <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">
        {paidOrConfirmed ? <T>{"Thanks — your order is in"}</T> : waitingTransfer ? <T>{"Thanks — waiting for your payment"}</T> : unfinished ? <T>{"Payment not completed"}</T> : waitingCard ? <T>{"Waiting for payment"}</T> : <T>{"Order cancelled"}</T>}
      </h1>
      <p className="mt-2 text-leaf-900/70">
        <T>{"Order"}</T>{" "}<span className="font-semibold">{so.number}</span> · {aud(so.totalCents)} {" "}<T>{"· delivery"}</T>{" "}{<Tx>{prettyDate(so.deliveryDate)}</Tx>}
        {so.creditAppliedCents > 0 && so.creditAppliedCents < so.totalCents && (
          <span className="mt-1 block text-sm">
            <T vars={{ credit: aud(so.creditAppliedCents), rest: aud(so.totalCents - so.creditAppliedCents) }}>{"{credit} paid with store credit · {rest} to pay"}</T>
          </span>
        )}
      </p>
      <p className="mt-3 text-sm text-leaf-900/60">
        {paidOrConfirmed
          ? so.paymentMethod === "card"
            ? <T>{"Payment received. You can follow packing and delivery from your account."}</T>
            : so.paymentStatus === "paid" && so.creditAppliedCents > 0
              ? <T>{"Paid with your store credit. You can follow packing and delivery from your account."}</T>
              : so.paymentMethod === "bank_transfer"
              ? <T>{"Please pay by bank transfer using your order number as the reference."}</T>
              : <T>{"We'll invoice your account. You can follow packing and delivery from your account."}</T>
          : waitingTransfer
            ? <T>{"Please pay by bank transfer using your order number as the reference. We'll confirm your order and book its delivery once the payment is in."}</T>
          : unfinished
            ? <T>{"Your items are held for a short while. Try paying again, or use another way to pay."}</T>
            : waitingCard
              ? <T>{"We're confirming your payment with the bank. This page updates when you refresh."}</T>
              : <T>{"This order was cancelled and the stock released."}</T>}
      </p>
      {canChange && (
        <p className="mx-auto mt-5 max-w-sm rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200/70">
          <T>{"Forgot something? You can add, remove or change products on this order until midnight tonight, from View order."}</T>
        </p>
      )}
      <div className="mt-8 flex justify-center gap-2">
        {unfinished && stripeEmbedded() && (
          <Link href={`/checkout/pay?order=${so.id}`} className="inline-flex h-11 items-center rounded-md bg-tomato px-5 text-sm font-semibold text-white">
            <T>{"Pay now"}</T></Link>
        )}
        <Link href={`/portal/orders/${so.id}`} className="inline-flex h-11 items-center rounded-md bg-leaf-700 px-5 text-sm font-semibold text-white">
          <T>{"View order"}</T></Link>
        <Link href="/products" className="inline-flex h-11 items-center rounded-md border border-leaf-950/15 bg-white px-5 text-sm font-semibold">
          <T>{"Keep shopping"}</T></Link>
      </div>
    </main>
  );
}
