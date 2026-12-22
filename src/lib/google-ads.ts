import type { GoogleAdsLabels } from "./db/schema";

// Google Ads conversion tracking: which ad clicks led to an account, an enquiry or an order. Only
// on the public shop, never for staff, and off for a browser that asked not to be tracked (the
// no-ads cookie from the privacy page, or Global Privacy Control). No remarketing: Google isn't
// allowed to use these visits to show people ads elsewhere. What's sent is the kind of conversion
// and, for an order, its value and number: never names, emails or what was bought.

export type ConversionKind = keyof GoogleAdsLabels;
export const CONVERSION_KINDS: ConversionKind[] = ["signup", "enquiry", "order"];

/** Set by the privacy page's switch: this browser doesn't take part. */
export const NO_ADS_COOKIE = "no-ads";

/** What the shop's pages need: the tag id and where each conversion goes ("AW-123/label"). */
export type AdsConfig = { id: string; sendTo: Partial<Record<ConversionKind, string>> };

const ID = /^AW-\d{6,14}$/;
const LABEL = /^[A-Za-z0-9_-]{4,64}$/;

/**
 * The tag id from what was pasted: "AW-123456789", "123456789", or a whole snippet or send_to
 * value ("AW-123456789/AbC"). Null when there's none; "" for an empty box.
 */
export function parseAdsId(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  const m = s.match(/AW-\d{6,14}/i) ?? (/^\d{6,14}$/.test(s) ? [`AW-${s}`] : null);
  return m ? m[0].toUpperCase() : null;
}

/** A conversion label from what was pasted: the label itself, or a whole "AW-123/label". Null when it isn't one; "" for an empty box. */
export function parseAdsLabel(raw: string): string | null {
  const s = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!s) return "";
  const label = s.includes("/") ? s.slice(s.lastIndexOf("/") + 1) : s;
  return LABEL.test(label) ? label : null;
}

/** The shop's config, or null when tracking is off (no id saved, or a broken one). */
export function adsConfig(s: { googleAdsId: string; googleAdsLabels: GoogleAdsLabels }): AdsConfig | null {
  if (!ID.test(s.googleAdsId)) return null;
  const sendTo: AdsConfig["sendTo"] = {};
  for (const k of CONVERSION_KINDS) {
    const label = s.googleAdsLabels?.[k];
    if (label && LABEL.test(label)) sendTo[k] = `${s.googleAdsId}/${label}`;
  }
  return { id: s.googleAdsId, sendTo };
}
