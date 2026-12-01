"use client";

import { loadStripe, type StripeCheckoutLoadActionsSuccess, type StripePaymentElement } from "@stripe/stripe-js";
import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { startCardPayment } from "@/app/actions/shop";
import { useLocale, useT } from "@/components/i18n";
import { cx } from "@/components/ui";

/** What the checkout form needs to charge the card typed in. */
export type InlineCard = { sessionId: string; actions: StripeCheckoutLoadActionsSuccess };

// The shop's own look, inside Stripe's frame.
const APPEARANCE = {
  theme: "stripe" as const,
  variables: { colorPrimary: "#1e6b44", colorText: "#0b2a1c", colorDanger: "#b42318", borderRadius: "8px", fontFamily: "Inter, system-ui, sans-serif", fontSizeBase: "16px" },
};

/**
 * Stripe's card fields, right in the checkout. What's typed goes from the customer's browser straight
 * to Stripe (the fields are Stripe's own frame). `onChange` gives the form what it needs to charge the
 * card, null while loading, or "failed" when the fields can't be shown (the form then goes to the
 * payment page instead, as it does without them). A new amount starts afresh.
 */
export function InlineCardFields({ publishableKey, amountCents, useCredit, locked, onChange }: { publishableKey: string; amountCents: number; useCredit: boolean; locked: boolean; onChange: (card: InlineCard | "failed" | null) => void }) {
  const tr = useT();
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const tell = useRef(onChange);
  useEffect(() => {
    tell.current = onChange;
  });

  useEffect(() => {
    let gone = false;
    let element: StripePaymentElement | null = null;
    tell.current(null);
    (async () => {
      const [stripe, started] = await Promise.all([loadStripe(publishableKey, { locale: locale === "zh" ? "zh" : "en" }), startCardPayment(useCredit)]);
      if (gone) return;
      if (!stripe) throw new Error("Stripe.js didn't load");
      if (!started.ok || !started.data) throw new Error(started.ok ? "No card session" : started.error);
      // What we'd charge isn't what the page shows (the cart changed in another tab): not here, then.
      if (started.data.amountCents !== amountCents) throw new Error("The amount has changed");
      const sdk = stripe.initCheckoutElementsSdk({ clientSecret: started.data.clientSecret, elementsOptions: { appearance: APPEARANCE }, adaptivePricing: { allowed: false } });
      const loaded = await sdk.loadActions();
      if (gone) return;
      if (loaded.type === "error") throw new Error(loaded.error.message);
      // Stripe's own total, checked against ours before anything can be charged.
      const total = loaded.actions.getSession().total.total.minorUnitsAmount;
      if (total !== amountCents) throw new Error(`Stripe's total is ${total}, not ${amountCents}`);
      element = sdk.createPaymentElement({ layout: "tabs" });
      const sessionId = started.data.sessionId;
      element.on("ready", () => {
        if (gone) return;
        setReady(true);
        tell.current({ sessionId, actions: loaded.actions });
      });
      element.on("loaderror", (e) => {
        if (gone) return;
        console.error(e.error);
        tell.current("failed");
      });
      element.mount(box.current!);
    })().catch((e: unknown) => {
      if (gone) return;
      console.error(e);
      tell.current("failed");
    });
    return () => {
      gone = true;
      setReady(false);
      element?.destroy();
    };
  }, [publishableKey, amountCents, useCredit, locale]);

  return (
    <div className="px-5 pb-5">
      <div className="relative min-h-40">
        {/* In the fields' shape while they load, so the page doesn't jump. */}
        {!ready && (
          <div aria-busy className="absolute inset-0 space-y-3">
            <span className="sr-only">{tr("Loading the card form…")}</span>
            {[0, 1].map((i) => (
              <div key={i}>
                <span className="block h-3 w-24 animate-pulse rounded bg-leaf-950/8" />
                <span className="mt-2 block h-11 animate-pulse rounded-md bg-leaf-950/6" />
              </div>
            ))}
          </div>
        )}
        <div ref={box} inert={locked} className={cx("relative transition-opacity duration-300", ready ? "opacity-100" : "opacity-0")} />
      </div>
      <p className="mt-3 flex items-start gap-2 text-xs text-leaf-900/55">
        <LockKeyhole className="mt-px size-3.5 shrink-0" />
        {tr("Card details go straight to Stripe over an encrypted connection. We never see or store them.")}
      </p>
    </div>
  );
}
