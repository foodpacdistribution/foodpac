import { Coffee, type LucideIcon, Package, ShoppingBag, Snowflake, SprayCan, Utensils, Wheat } from "lucide-react";

// Everything a customer reads on the public website lives here, so the wording,
// product ranges and contact details can be changed without touching the layout.
// Leave phone/email/address empty to hide them; the contact form always works.

// Company details (name, phone, email, hours…) live in site-info.ts, which emails and
// invoices use too.
export { OG_IMAGE, SITE } from "./site-info";

/**
 * Icons for the categories the shop started with (on tiles of products without a photo). The
 * categories themselves, their order and descriptions are in the back office (Products → Categories);
 * any other category gets the box.
 */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  "Takeaway containers": Package,
  "Cups & lids": Coffee,
  "Bags & wraps": ShoppingBag,
  "Cutlery & napkins": Utensils,
  "Cleaning & hygiene": SprayCan,
  "Pantry & dry goods": Wheat,
  "Frozen food": Snowflake,
};

export const categoryIcon = (name: string): LucideIcon => CATEGORY_ICONS[name] ?? Package;

/** A category as the website gets it (lib/shop listCategories): products on sale, description, in the menus or not. */
export type CategoryCount = { name: string; n: number; text: string; showInMenu: boolean };

export const STEPS = [
  { title: "Open an account", text: "Tell us about your business and what you go through each week. We'll set up your account and price list." },
  { title: "Order your way", text: "Order online any time at your own prices, send it by phone or email, or set up a standing order that repeats automatically." },
  { title: "We plan the run", text: "Every morning our routing system plans the day's deliveries around your delivery window." },
  { title: "Delivered with proof", text: "Our driver delivers to your door, and every drop is recorded with a photo and signature." },
];

type PosterLink = { label: string; href: string };

/**
 * Home page posters, shown in turn at the top of the page. Change the wording, order or links here.
 * `art` picks the illustration on the right: "categories" (range tiles with product counts),
 * "products" (photos from `categories`), "delivery" (a tracking card) or "ranges" (every range).
 * `image` (optional) is a photo or designed poster in /public, e.g. "/brand/posters/cups.jpg",
 * shown full width behind the text instead of the art (about 2400 × 900, subject on the right).
 */
export type Poster = {
  id: string;
  /** Short name on the poster's tab under the carousel. */
  tab: string;
  tone: "leaf" | "tomato" | "navy" | "night";
  eyebrow: string;
  title: string;
  text: string;
  cta: PosterLink;
  /** Second button for visitors who aren't signed in, and for signed-in customers. */
  secondary?: { guest?: PosterLink; customer?: PosterLink };
  art: "categories" | "products" | "delivery" | "ranges";
  categories?: string[];
  image?: string;
};

export const POSTERS: Poster[] = [
  {
    id: "welcome",
    tab: "Order online",
    tone: "leaf",
    eyebrow: "Wholesale · Brisbane and South East Queensland",
    title: "Food packaging and kitchen supplies for Brisbane food businesses.",
    text: "Order by the carton at your account prices. Our drivers deliver on weekday mornings, and you can follow the van on the day.",
    cta: { label: "Shop all products", href: "/products" },
    secondary: { guest: { label: "Open a trade account", href: "/register" }, customer: { label: "Quick order", href: "/portal/quick-order" } },
    art: "categories",
  },
  {
    id: "packaging",
    tab: "Takeaway packaging",
    tone: "tomato",
    eyebrow: "Takeaway packaging",
    title: "Containers, cups and lids for every order you send out.",
    text: "Kraft, plastic and compostable ranges in carton quantities, at your own trade price.",
    cta: { label: "Shop takeaway containers", href: "/categories/takeaway-containers" },
    secondary: { guest: { label: "Cups & lids", href: "/categories/cups-and-lids" }, customer: { label: "Cups & lids", href: "/categories/cups-and-lids" } },
    art: "products",
    categories: ["Takeaway containers", "Cups & lids", "Bags & wraps"],
  },
  {
    id: "delivery",
    tab: "Delivery",
    tone: "navy",
    eyebrow: "Delivery",
    title: "Planned weekday runs, right to your back door.",
    text: "Pick a delivery window, follow the van on the day and get a photo and signature with every drop.",
    cta: { label: "How delivery works", href: "/#delivery" },
    secondary: { customer: { label: "Track my deliveries", href: "/portal/deliveries" } },
    art: "delivery",
  },
  {
    id: "one-supplier",
    tab: "One supplier",
    tone: "night",
    eyebrow: "One account, one invoice",
    title: "Packaging, cleaning and pantry staples on one delivery.",
    text: "Fewer suppliers to chase. Order everything your kitchen goes through from one place.",
    cta: { label: "Browse all ranges", href: "/products" },
    secondary: { guest: { label: "Ask for a price list", href: "/#contact" }, customer: { label: "Buy again", href: "/portal/quick-order" } },
    art: "ranges",
  },
];

/** A category's own address, e.g. "Cups & lids" → /categories/cups-and-lids. */
/** Letters in any script are kept, so a category named in Chinese still gets an address. */
export const categorySlug = (name: string) =>
  name.toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
export const categoryHref = (name: string) => `/categories/${categorySlug(name)}`;

/** False for a link to a category with nothing on sale, so the posters never send people to an empty page. */
export function linksToStock(href: string, counts: { name: string; n: number }[]) {
  const m = /^\/categories\/([^/?#]+)/.exec(href);
  return !m || counts.some((c) => c.n > 0 && categorySlug(c.name) === decodeURIComponent(m[1]));
}

/**
 * The categories in the menus, in their order, that have something in them, so shoppers aren't
 * sent to "Coming soon" pages. While the catalogue is still empty, all of them (menus are never
 * bare). Empty and hidden categories keep their pages; they're just not offered.
 */
export function stockedCategories(counts: CategoryCount[]) {
  const menu = counts.filter((c) => c.showInMenu);
  const live = menu.filter((c) => c.n > 0);
  return (live.length ? live : menu).map((c) => ({ title: c.name, text: c.text, icon: categoryIcon(c.name) }));
}
