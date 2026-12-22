"use client";

import { useEffect } from "react";
import type { AdsConfig, ConversionKind } from "@/lib/google-ads";

// The Google Ads tag, loaded only when the layout renders it (tracking switched on, a visitor who
// isn't staff and hasn't opted out). Conversions reported before it has started (a page's effects
// run before its layout's) wait here and go once it has.

type Gtag = (...args: unknown[]) => void;
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

let config: AdsConfig | null = null;
let waiting: [ConversionKind, ConversionDetails][] = [];

type ConversionDetails = { value?: number; transactionId?: string };

function send(kind: ConversionKind, d: ConversionDetails) {
  const to = config?.sendTo[kind];
  if (!to || !window.gtag) return;
  window.gtag("event", "conversion", {
    send_to: to,
    ...(d.value !== undefined ? { value: d.value, currency: "AUD" } : {}),
    // Google counts an order once however often its page is opened.
    ...(d.transactionId ? { transaction_id: d.transactionId } : {}),
  });
}

/** Tells Google Ads a visitor did something worth counting. Does nothing when tracking is off. */
export function trackConversion(kind: ConversionKind, d: ConversionDetails = {}) {
  if (config) send(kind, d);
  else if (waiting.length < 10) waiting.push([kind, d]);
}

/** Starts the tag. Visitors whose browser sends Global Privacy Control are left out. */
export function GoogleAdsTag({ ads }: { ads: AdsConfig }) {
  useEffect(() => {
    if ((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) {
      waiting = [];
      return;
    }
    if (!window.gtag) {
      window.dataLayer = window.dataLayer || [];
      // gtag.js reads the queue as `arguments` objects, so this must be a plain function.
      window.gtag = function gtag() {
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer!.push(arguments);
      };
      window.gtag("js", new Date());
      // Measuring only: these visits aren't used to show people ads elsewhere.
      window.gtag("config", ads.id, { allow_ad_personalization_signals: false });
      const s = document.createElement("script");
      s.async = true;
      s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ads.id)}`;
      document.head.appendChild(s);
    }
    config = ads;
    const queued = waiting;
    waiting = [];
    for (const [kind, d] of queued) send(kind, d);
  }, [ads]);
  return null;
}

/** Reports a conversion once when shown (an order's thank-you page). */
export function Conversion({ kind, value, transactionId }: { kind: ConversionKind; value?: number; transactionId?: string }) {
  useEffect(() => trackConversion(kind, { value, transactionId }), [kind, value, transactionId]);
  return null;
}
