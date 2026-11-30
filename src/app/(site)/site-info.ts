// The company's details, shown on the website, in emails and on invoices, and given to
// search engines. Leave phone/email/address empty to hide them; the contact form always works.

export const SITE = {
  name: "Foodpac Distribution",
  /** The company's registered name, at the top of invoices. */
  legalName: "Foodpac Distribution Pty Ltd",
  tagline: "Food & packaging supplies, delivered.",
  serviceArea: "South East Queensland",
  phone: "",
  email: "",
  address: "",
  hours: "Mon–Fri · 6am – 4pm",
  /** The same hours for Google, in schema.org form. */
  openingHours: ["Mo-Fr 06:00-16:00"],
  /** The business's other official pages (Google Business Profile, Facebook, Instagram, LinkedIn…), for Google's knowledge panel. */
  sameAs: [] as string[],
  /** Printed on tax invoices and shown on the website and emails. An ABN set in Settings replaces it. */
  abn: "76 691 771 730",
};

export type SiteInfo = typeof SITE;

/** The site-wide description (search results, link previews), translated on /zh pages. */
export const SITE_DESCRIPTION =
  "Wholesale food packaging, takeaway containers, cups, cleaning supplies and dry goods for cafés, restaurants and takeaway shops across Brisbane and South East Queensland. Order online at your trade prices and track every delivery.";

/**
 * The site's link-preview picture (app/opengraph-image.png). A page that sets its own `openGraph`
 * replaces the site-wide one, picture included, so pages without a picture of their own name this.
 */
export const OG_IMAGE = "/opengraph-image.png";

/** SITE with the business details set in the back office (Settings) filled in over it. */
export function siteInfo(s: { contactPhone: string; contactEmail: string; contactAddress: string; abn: string; openingHours: string }): SiteInfo {
  const hours = s.openingHours.trim() || SITE.hours;
  return {
    ...SITE,
    phone: s.contactPhone.trim() || SITE.phone,
    email: s.contactEmail.trim() || SITE.email,
    address: s.contactAddress.trim() || SITE.address,
    abn: s.abn.trim() || SITE.abn,
    hours,
    // The machine-readable hours only match the written-in ones; custom hours are left out for Google.
    openingHours: hours === SITE.hours ? SITE.openingHours : [],
  };
}

/**
 * An Australian address as schema.org wants it: "81 Pentex St, Salisbury QLD 4107" becomes street,
 * suburb, state and postcode, so Google can match it to the map. Anything else stays one line.
 */
export function postalAddress(address: string) {
  const m = address.trim().match(/^(.+?),\s*([^,]+?)\s+(QLD|NSW|VIC|SA|WA|TAS|NT|ACT)\s+(\d{4})(?:,?\s*Australia)?$/i);
  if (!m) return { "@type": "PostalAddress", streetAddress: address.trim(), addressRegion: "QLD", addressCountry: "AU" };
  return { "@type": "PostalAddress", streetAddress: m[1].trim(), addressLocality: m[2].trim(), addressRegion: m[3].toUpperCase(), postalCode: m[4], addressCountry: "AU" };
}
