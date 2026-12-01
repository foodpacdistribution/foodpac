// iPhones: going back to a page that was scrolled down. Safari shows its own picture of the page
// while it's swiped in, then takes that away before it has painted the real one so far down: the
// screen goes blank for a moment. So what was on the screen is kept when the page is left (a still
// copy of just that part, already painted but see-through) and shown the
// moment they go back, until the page itself has been painted.

type Kept = { path: string; el: HTMLElement; scrolling: HTMLElement[]; top: number; tucked: boolean };
/** The pages they came through, the last one on top. */
let kept: Kept[] = [];
const MOST = 2;
/** Long enough for the page to be painted underneath. */
const COVER_MS = 900;

const here = () => location.pathname + location.search;
const pageOf = () => document.querySelector<HTMLElement>(".shop:not(.kept-page) main");

/** iPhones and iPads. */
export const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const shown = (r: DOMRect) => r.height > 0 && r.bottom > -40 && r.top < innerHeight + 40;

/** A still copy of one part of the page, where it is on the screen; cards off the screen are left out, their space kept. */
function stillCopy(part: HTMLElement) {
  const r = part.getBoundingClientRect();
  const cards = [...part.querySelectorAll<HTMLElement>("[data-product-card]")].map((c) => c.getBoundingClientRect());
  const copy = part.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLElement>("[data-product-card]").forEach((c, i) => {
    const at = cards[i];
    c.removeAttribute("data-product-card");
    if (!at || shown(at)) return;
    const gap = document.createElement("div");
    gap.className = c.className;
    gap.style.height = `${at.height}px`;
    c.replaceWith(gap);
  });
  copy.querySelectorAll("script, dialog, video, iframe").forEach((el) => el.remove());
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  copy.querySelectorAll(".product-photo").forEach((el) => el.setAttribute("data-copy", ""));
  copy.querySelectorAll("img").forEach((img) => {
    img.loading = "eager";
    img.decoding = "sync";
  });
  Object.assign(copy.style, { position: "absolute", inset: "auto", top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, margin: "0", translate: "none", transform: "none" });
  return copy;
}

/** Called as a link is tapped, before anything changes. */
export function keepPage() {
  if (!isIOS() || !matchMedia("(max-width: 639px)").matches) return;
  const page = pageOf();
  // At the top it's painted straight away.
  if (!page || scrollY < 80) return;
  const shop = page.closest<HTMLElement>(".shop")!;
  const el = document.createElement("div");
  el.className = "shop kept-page";
  el.setAttribute("aria-hidden", "true");
  el.inert = true;
  const scrolling: HTMLElement[] = [];
  const parts: [HTMLElement | null, boolean][] = [
    [page, true],
    [shop.querySelector<HTMLElement>(":scope > footer"), true],
    [shop.querySelector<HTMLElement>("[data-back-to-top]"), false],
    [shop.querySelector<HTMLElement>(".cart-bar"), false],
    [shop.querySelector<HTMLElement>(".shop-header"), false],
  ];
  for (const [part, moves] of parts) {
    if (!part || !shown(part.getBoundingClientRect())) continue;
    const copy = stillCopy(part);
    if (moves) scrolling.push(copy);
    el.append(copy);
  }
  document.body.append(el);
  kept = kept.filter((k) => k.path !== here() || (k.el.remove(), false));
  kept.push({ path: here(), el, scrolling, top: page.getBoundingClientRect().top, tucked: shop.querySelector<HTMLElement>(".shop-header")?.dataset.tucked !== undefined });
  while (kept.length > MOST) kept.shift()!.el.remove();
}

/** The header as the page was left (see HeaderTuck), without sliding there. */
export function tuckAtOnce() {
  const header = document.querySelector<HTMLElement>(".shop-header");
  if (!header) return;
  header.style.transition = "none";
  header.dataset.tucked = "";
  setTimeout(() => (header.style.transition = ""), 400);
}

/** Back (or forward) was pressed or swiped: the address is already the page they're going to. */
export function showKept() {
  const i = kept.findLastIndex((k) => k.path === here());
  // Any page after it has been left behind too.
  const gone = kept.splice(i < 0 ? kept.length : i);
  const k = gone.shift();
  gone.forEach((g) => g.el.remove());
  if (!k) return;
  k.el.dataset.up = "";
  if (k.tucked) tuckAtOnce();
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    removeEventListener("touchstart", end);
    k.el.remove();
  };
  // A finger on the page wants the page.
  setTimeout(() => !over && addEventListener("touchstart", end, { passive: true }), 60);
  setTimeout(end, COVER_MS);
  // Safari's bars may have changed size since: keep in line with the page underneath.
  const line = () => {
    if (over) return;
    const page = pageOf();
    const d = page ? page.getBoundingClientRect().top - k.top : 0;
    if (d && Math.abs(d) < 120) k.scrolling.forEach((c) => (c.style.transform = `translateY(${d}px)`));
    requestAnimationFrame(line);
  };
  requestAnimationFrame(line);
}

/** Forgets every kept page (a flight back does its own covering). */
export function dropKept() {
  kept.forEach((k) => k.el.remove());
  kept = [];
}

/** Keeps the page whenever a link to another page of the site is tapped. */
export function watchLinks() {
  const on = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || a.target || a.origin !== location.origin || a.hasAttribute("download")) return;
    if (a.pathname + a.search !== here()) keepPage();
  };
  document.addEventListener("click", on, { capture: true });
  return () => {
    document.removeEventListener("click", on, { capture: true });
    dropKept();
  };
}
