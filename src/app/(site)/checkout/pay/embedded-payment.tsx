"use client";

import { loadStripe, type StripeEmbeddedCheckout } from "@stripe/stripe-js";
import { RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cardCheckoutSecret } from "@/app/actions/shop";
import { useT } from "@/components/i18n";
import { cx } from "@/components/ui";

/** A message from our own action ("This order doesn't need paying"), shown as it is. */
class PayError extends Error {}

/**
 * Stripe's card form, on our page. Card details go from the customer's browser straight to
 * Stripe (the form is Stripe's own frame); when the payment goes through we move on to the
 * confirmation page without a reload.
 */
export function EmbeddedPayment({ orderId, publishableKey }: { orderId: string; publishableKey: string }) {
  const tr = useT();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let gone = false;
    let checkout: StripeEmbeddedCheckout | null = null;
    let sessionId = "";
    let showAnyway: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const stripe = await loadStripe(publishableKey);
      if (!stripe) throw new Error("Stripe.js didn't load");
      const c = await stripe.createEmbeddedCheckoutPage({
        fetchClientSecret: async () => {
          const r = await cardCheckoutSecret(orderId);
          if (!r.ok) throw new PayError(r.error);
          sessionId = r.data!.sessionId;
          return r.data!.clientSecret;
        },
        onComplete: () => router.replace(`/checkout/done?order=${orderId}&session_id=${encodeURIComponent(sessionId)}`),
        onAnalyticsEvent: (e) => {
          if (e.eventType === "checkoutRendered") setReady(true);
        },
      });
      // Only one form may exist at a time: a quick remount (or a retry) drops the earlier one.
      if (gone) return c.destroy();
      checkout = c;
      c.mount(box.current!);
      // In case the "rendered" event never comes, don't keep the placeholder over a working form.
      showAnyway = setTimeout(() => setReady(true), 4000);
    })().catch((e: unknown) => {
      if (gone) return;
      console.error(e);
      setError(e instanceof PayError ? e.message : tr("The card form didn't load. Check your connection and try again."));
    });
    return () => {
      gone = true;
      clearTimeout(showAnyway);
      checkout?.destroy();
    };
  }, [orderId, publishableKey, router, tr, tries]);

  if (error)
    return (
      <div className="grid min-h-72 place-items-center rounded-2xl bg-white/70 p-8 text-center ring-1 ring-leaf-950/8">
        <div>
          <p className="font-medium text-red-700">{error}</p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setReady(false);
              setTries((n) => n + 1);
            }}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-md bg-leaf-700 px-4 text-sm font-semibold text-white hover:bg-leaf-800"
          >
            <RotateCcw className="size-4" /> {tr("Try again")}
          </button>
        </div>
      </div>
    );

  return (
    <div className="relative min-h-[34rem] overflow-hidden rounded-2xl bg-white ring-1 ring-leaf-950/8">
      {/* Placeholder in the form's shape while Stripe loads, so the page doesn't jump. */}
      <div aria-hidden={ready} aria-busy={!ready} className={cx("absolute inset-0 space-y-4 p-6 transition-opacity duration-300", ready ? "pointer-events-none opacity-0" : "opacity-100")}>
        <span className="sr-only">{tr("Loading the card form…")}</span>
        {[["w-24", "h-11"], ["w-32", "h-11"], ["w-28", "h-24"], ["w-20", "h-11"]].map(([label, field], i) => (
          <div key={i}>
            <span className={cx("block h-3 animate-pulse rounded bg-leaf-950/8", label)} />
            <span className={cx("mt-2 block animate-pulse rounded-md bg-leaf-950/6", field)} />
          </div>
        ))}
        <span className="block h-12 animate-pulse rounded-md bg-leaf-950/10" />
      </div>
      <div ref={box} className={cx("relative transition-opacity duration-300", ready ? "opacity-100" : "opacity-0")} />
    </div>
  );
}
