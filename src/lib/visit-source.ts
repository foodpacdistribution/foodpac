// Which ad, search engine or site a visitor came from, in a few words ("google / cpc / spring-cafes"),
// so the office can see which ones bring accounts and orders. Kept in the visitor's own browser (not
// a cookie, nothing sent to ad companies) and only passed on with a sign-up or an enquiry.

/** How long a visit counts for: people often open an account days after tapping the ad. */
const KEEP_DAYS = 30;
const KEY = "visit-source";
const MAX = 120;

/** A short label from what an address or form says; null when there's nothing in it. */
export function cleanSource(raw: string | null | undefined) {
  const s = (raw ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, MAX) : null;
}

/** Click ids the ad networks add to a link by themselves, for ads without utm_ tags. */
const CLICK_IDS: [string, string][] = [
  ["gclid", "google / cpc"],
  ["gbraid", "google / cpc"],
  ["wbraid", "google / cpc"],
  ["msclkid", "bing / cpc"],
  ["ttclid", "tiktok"],
  ["fbclid", "facebook"],
];

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|baidu|ecosia)\./;

/** What the link itself says (utm_ tags or an ad's click id): the surest answer. */
export function taggedSource(search: string) {
  const q = new URLSearchParams(search);
  if (q.get("utm_source")?.trim()) {
    const parts = ["utm_source", "utm_medium", "utm_campaign"].map((k) => cleanSource(q.get(k)?.slice(0, 60))).filter(Boolean);
    return cleanSource(parts.join(" / "));
  }
  return CLICK_IDS.find(([k]) => q.has(k))?.[1] ?? null;
}

/** The site whose link they followed; null for our own pages, the card page, or none. */
export function referrerSource(referrer: string, ownHost: string) {
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return null;
  }
  const bare = (h: string) => h.replace(/^www\./, "");
  if (!host || bare(host) === bare(ownHost.toLowerCase()) || /(^|\.)stripe\.com$/.test(host)) return null;
  const engine = SEARCH.exec(host);
  return engine ? `${engine[2]} / search` : cleanSource(bare(host));
}

let current: string | undefined;

/**
 * This visitor's source ("" when unknown), worked out once per page load. An ad they've just
 * tapped replaces what was remembered; a plain link or search only counts if nothing was.
 */
export function visitSource(): string {
  if (current !== undefined) return current;
  const tagged = taggedSource(window.location.search);
  const now = Date.now();
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as { s?: unknown; at?: unknown } | null;
    const live = kept && typeof kept.s === "string" && typeof kept.at === "number" && now - kept.at < KEEP_DAYS * 86_400_000 ? kept.s : null;
    const fresh = tagged ?? (live ? null : referrerSource(document.referrer, window.location.hostname));
    if (fresh) localStorage.setItem(KEY, JSON.stringify({ s: fresh, at: now }));
    else if (kept && !live) localStorage.removeItem(KEY);
    current = fresh ?? live ?? "";
  } catch {
    // No storage (private window): what this page itself says still counts.
    current = tagged ?? referrerSource(document.referrer, window.location.hostname) ?? "";
  }
  return current;
}
