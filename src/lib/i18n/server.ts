import "server-only";
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { siteUrl } from "@/lib/site-url";
import { getDb } from "@/lib/db";
import { categoryZh } from "@/lib/category-store";
import { isLocale, loadZh, type Locale, LOCALE_COOKIE, translate, translatePack, URL_LOCALE_HEADER, withExtra, zhPath } from "./index";

/**
 * The language the address itself asks for: "zh" on /zh/… pages (the proxy rewrites them to the
 * normal page and sets this header), otherwise null. Search engines index each language here.
 */
export const getUrlLocale = cache(async (): Promise<Locale | null> => {
  const v = (await headers()).get(URL_LOCALE_HEADER);
  return isLocale(v) ? v : null;
});

/** The visitor's language: the /zh address if they're on one, else their saved choice (cookie). */
export const getLocale = cache(async (): Promise<Locale> => {
  const fromUrl = await getUrlLocale();
  if (fromUrl) return fromUrl;
  const v = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(v) ? v : "en";
});

/**
 * Canonical address and language alternates (hreflang) for a public page, so Google indexes the
 * English page and its /zh twin as one page in two languages.
 */
export async function languageAlternates(path: string) {
  const zh = (await getUrlLocale()) === "zh";
  return { canonical: zh ? zhPath(path) : path, languages: { "en-AU": path, "zh-CN": zhPath(path), "x-default": path } };
}

/**
 * Full addresses in the page's own language, for structured data: on a /zh page every link goes to
 * its /zh twin, so the Chinese page's breadcrumbs don't send Google to the English pages.
 */
export async function pageUrl() {
  const [zh, base] = [(await getUrlLocale()) === "zh", siteUrl()];
  return (path: string) => `${base}${zh ? zhPath(path) : path}`;
}

/**
 * Chinese words kept in the database (category names and descriptions), read once per request and
 * only for 中文 pages. A database that can't be reached just means the built-in words.
 */
export const getExtraZh = cache(async (): Promise<Record<string, string>> => {
  if ((await getLocale()) !== "zh") return {};
  try {
    return await categoryZh(await getDb());
  } catch {
    return {};
  }
});

/** Translator for server code that needs a plain string (metadata, emails…). */
export async function getT() {
  const locale = await getLocale();
  const dict = locale === "zh" ? withExtra(await loadZh(), await getExtraZh()) : null;
  return (text: string, vars?: Record<string, string | number>) => translate(dict, text, vars);
}

/** Pack sizes ("12 packets / carton") for server code that needs a plain string. */
export async function getPack() {
  const locale = await getLocale();
  const dict = locale === "zh" ? await loadZh() : null;
  return (text: string) => translatePack(dict, text);
}

/**
 * `export const generateMetadata = translatedTitle("Sign in")`: the browser tab reads the page's
 * title in the visitor's language, like everything else on it.
 */
export function translatedTitle(title: string, rest: Omit<Metadata, "title"> = {}) {
  return async (): Promise<Metadata> => ({ ...rest, title: (await getT())(title) });
}

/** Formats moments ("6 Dec 2026, 2:44 pm") for the page being shown, in its language. */
export async function dateFormat(opts: Intl.DateTimeFormatOptions) {
  const tr = await getT();
  const f = new Intl.DateTimeFormat("en-AU", opts);
  return { format: (d: Date) => tr(f.format(d)) };
}
