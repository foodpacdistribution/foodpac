"use client";

import { loadStripe, type StripeCheckoutLoadActionsSuccess, type StripeExpressCheckoutElementConfirmEvent, type StripePaymentElement } from "@stripe/stripe-js";
import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { startCardPayment } from "@/app/actions/shop";
import { useLocale, useT } from "@/components/i18n";
import { cx } from "@/components/ui";

/** A wallet's go-ahead (Apple Pay, Google Pay), to pass on when charging it. */
export type WalletConfirm = StripeExpressCheckoutElementConfirmEvent;

/** What the checkout form needs to charge what was chosen. */
export type InlineCard = { sessionId: string; actions: StripeCheckoutLoadActionsSuccess };

// The shop's own look, inside Stripe's frame.
const APPEARANCE = {
  theme: "stripe" as const,
  variables: { colorPrimary: "#1e6b44", colorText: "#0b2a1c", colorDanger: "#b42318", borderRadius: "8px", fontFamily: "Inter, system-ui, sans-serif", fontSizeBase: "16px" },
};

/**
 * Stripe's ways to pay, right in the checkout: Apple Pay and Google Pay buttons where the phone has
 * them, then card and whatever else is switched on in Stripe (Alipay, Afterpay…). What's typed goes from the customer's browser straight
 * to Stripe (the fields are Stripe's own frame). `onChange` gives the form what it needs to charge the
 * card, null while loading, or "failed" when the fields can't be shown (the form then goes to the
 * payment page instead, as it does without them). A new amount starts afresh.
 */
export function InlineCardFields({ publishableKey, amountCents, useCredit, pickup, promoCode, locked, onChange, onWallet }: { publishableKey: string; amountCents: number; useCredit: boolean; pickup: boolean; promoCode: string | null; locked: boolean; onChange: (card: InlineCard | "failed" | null) => void; onWallet: (event: WalletConfirm) => void }) {
  const tr = useT();
  const locale = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const wallets = useRef<HTMLDivElement>(null);
  const [hasWallets, setHasWallets] = useState(false);
  const [ready, setReady] = useState(false);
  const tell = useRef(onChange);
  const wallet = useRef(onWallet);
  // Pickup and a promotion code only matter through the amount: the fields start afresh when that changes.
  const collect = useRef(pickup);
  const promo = useRef(promoCode);
  useEffect(() => {
    tell.current = onChange;
    wallet.current = onWallet;
    collect.current = pickup;
    promo.current = promoCode;
  });

  useEffect(() => {
    let gone = false;
    let element: StripePaymentElement | null = null;
    let express: { destroy: () => void } | null = null;
    tell.current(null);
    (async () => {
      const [stripe, started] = await Promise.all([loadStripe(publishableKey, { locale: locale === "zh" ? "zh" : "en" }), startCardPayment(useCredit, collect.current, promo.current)]);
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
      // Wallets have their own buttons above: from the Pay button they would be asked for too late (the
      // order is placed first), and phones only open them straight from a tap.
      element = sdk.createPaymentElement({ layout: "tabs", wallets: { applePay: "never", googlePay: "never" } });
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
      // The wallet buttons are an extra: card fields work without them.
      try {
        const options = { buttonHeight: 48, layout: { maxColumns: 2, maxRows: 2 }, paymentMethods: { applePay: "auto", googlePay: "auto", link: "never", paypal: "never", amazonPay: "never", klarna: "never" } };
        // (The types ask for every option; Stripe doesn't.)
        const w = sdk.createExpressCheckoutElement(options as unknown as Parameters<typeof sdk.createExpressCheckoutElement>[0]);
        express = w;
        // None on this device: no empty row.
        w.on("ready", (ev) => !gone && setHasWallets(!!ev.availablePaymentMethods && Object.values(ev.availablePaymentMethods).some(Boolean)));
        w.on("loaderror", () => !gone && setHasWallets(false));
        w.on("confirm", (ev) => !gone && wallet.current(ev));
        w.mount(wallets.current!);
      } catch (e) {
        console.error(e);
      }
    })().catch((e: unknown) => {
      if (gone) return;
      console.error(e);
      tell.current("failed");
    });
    return () => {
      gone = true;
      setReady(false);
      setHasWallets(false);
      element?.destroy();
      express?.destroy();
    };
  }, [publishableKey, amountCents, useCredit, locale]);

  return (
    <div className="px-5 pb-5">
      <div inert={locked} className={cx("grid transition-[grid-template-rows,opacity] duration-300", hasWallets ? "mb-4 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          <div ref={wallets} />
          <p className="mt-4 flex items-center gap-3 text-xs text-leaf-900/50 before:h-px before:flex-1 before:bg-leaf-950/10 after:h-px after:flex-1 after:bg-leaf-950/10">{tr("or")}</p>
        </div>
      </div>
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
