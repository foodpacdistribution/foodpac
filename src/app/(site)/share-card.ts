import "server-only";
import type { Metadata } from "next";
import { getLocale } from "@/lib/i18n/server";
import { OG_IMAGE, SITE } from "./site-info";

type OpenGraph = NonNullable<Metadata["openGraph"]>;

/**
 * A page's link preview (Open Graph). A page that sets its own `openGraph` replaces the site-wide
 * one whole (Next merges metadata shallowly), so the site name, language and type are filled in
 * here for every page. The Twitter/X card takes its title, description and picture from it.
 */
export async function shareCard(card: { title: string; description: string; url: string; images?: OpenGraph["images"] }): Promise<OpenGraph> {
  const locale = await getLocale();
  return {
    type: "website",
    siteName: SITE.name,
    locale: locale === "zh" ? "zh_CN" : "en_AU",
    title: card.title,
    description: card.description,
    url: card.url,
    images: card.images ?? [OG_IMAGE],
  };
}
