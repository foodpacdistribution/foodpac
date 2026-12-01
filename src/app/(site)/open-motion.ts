// Phones: opening a product. The card's photo flies to its place at the top of the product's page
// while the page is put together underneath. Only transform and opacity move, so the phone's
// graphics chip runs it by itself: it starts with the tap and keeps going however busy the page is.
// (A browser view transition has to freeze the screen and photograph a long list first.)

import { dropKept, isIOS, showKept, tuckAtOnce } from "./kept-page";

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const FLIGHT_MS = 380;
/** How long the cover takes to hide the list. */
const COVER_MS = 120;
/** The page isn't here after this long: stop covering it. */
const GIVE_UP_MS = 6000;

const FLIGHT_BACK_MS = 320;

type Flight = { sku: string; scrim: HTMLElement; clone: HTMLElement | null; landed: Promise<unknown>; arrive: () => void; over?: boolean };
let flight: Flight | null = null;
/** On the way back to the list. */
let returning = false;

/** Back or forward was pressed (or swiped): the next page shown is one they've been on. */
let popped = false;

/** Something is flying already, or they're going back: the page itself needn't fade. */
export function arrivesStill() {
  const was = popped;
  popped = false;
  return was || flight !== null || returning;
}

/** The list a product was opened from, and where its card was on the screen. Kept only while on that product's page. */
let origin: { path: string; sku: string; tile: DOMRect | null; hasImage: boolean; tucked: boolean } | null = null;
const here = () => location.pathname + location.search;
const productPath = (sku: string) => `/products/${encodeURIComponent(sku)}`;

/** The page being looked at. Going anywhere but between the list and the product opened from it forgets the list. */
export function notePage(pathname: string) {
  if (origin && pathname !== productPath(origin.sku) && pathname !== origin.path.split("?")[0]) origin = null;
}

/** The list this product was opened from, when that's the page before this one. */
export const cameFrom = (path: string) => !!origin && origin.path.split("?")[0] === path;

/** Phones and tablets held upright, unless movement is turned down. */
export const opensWithMotion = () => matchMedia("(max-width: 639px)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches && "animate" in Element.prototype;

/**
 * Starts the flight from a card, and calls `go` (which puts the product's page in place of the
 * history entry made here) once it's on the screen.
 * `tile` is the card's photo tile; without a photo the page just fades in.
 */
export function openProduct(sku: string, tile: HTMLElement | null, hasImage: boolean, go: () => void) {
  flight?.scrim.remove();
  flight?.clone?.remove();
  showPhotos(true);
  const header = document.querySelector<HTMLElement>(".shop-header");
  // Where the header ends once the page is at its top: it's shown whole there.
  const top = header?.offsetHeight ?? 0;

  const scrim = document.createElement("div");
  scrim.className = "open-scrim";
  scrim.setAttribute("aria-hidden", "true");

  let clone: HTMLElement | null = null;
  let landed: Promise<unknown> = Promise.resolve();
  const from = tile?.getBoundingClientRect();
  origin = { path: here(), sku, tile: from ?? null, hasImage, tucked: header?.dataset.tucked !== undefined };
  // Before anything is drawn over the list: Safari photographs the screen as the entry is made, and
  // shows that picture under the finger when they swipe back.
  history.pushState(null, "", productPath(sku));
  if (tile && hasImage && from && from.width) {
    const width = document.documentElement.clientWidth;
    const height = (width * 4) / 5;
    // The product page's top: its padding, the breadcrumb line and the gap under it (see OpeningProduct).
    const y = top + 12 + 20 + 12;
    clone = document.createElement("div");
    clone.className = "open-photo";
    clone.setAttribute("aria-hidden", "true");
    // Full size from the start and scaled down to the card: the picture is drawn once, sharp.
    Object.assign(clone.style, { top: `${y}px`, width: `${width}px`, height: `${height}px` });
    clone.append(...copyPhoto(tile));
    const s = from.width / width;
    const dx = from.left + from.width / 2 - width / 2;
    const dy = from.top + from.height / 2 - (y + height / 2);
    document.body.append(scrim, clone);
    landed = clone.animate([{ transform: `translate3d(${dx}px, ${dy}px, 0) scale(${s})` }, { transform: "none" }], { duration: FLIGHT_MS, easing: EASE, fill: "both" }).finished.catch(() => {});
  } else document.body.append(scrim);
  const covered = scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: COVER_MS, easing: "ease-out", fill: "both" }).finished.catch(() => {});

  let arrive = () => {};
  const arrived = new Promise<void>((r) => (arrive = r));
  const mine: Flight = { sku, scrim, clone, landed, arrive };
  flight = mine;
  const giveUp = setTimeout(arrive, GIVE_UP_MS);
  // Back before it opened: don't keep the list covered.
  addEventListener("popstate", arrive, { once: true });
  void arrived.then(() => {
    clearTimeout(giveUp);
    removeEventListener("popstate", arrive);
    // Two frames on, the page has been drawn: let it show through, the photo staying until it lands.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const out = scrim.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: "ease-out", fill: "both" }).finished.catch(() => {});
        void out.then(() => scrim.remove());
        void Promise.all([landed, out]).then(async () => {
          if (flight === mine) showPhotos(true);
          // The page itself may only come now (its stand-in was first): its photo stays visible.
          mine.over = true;
          // The same picture is underneath by now; a short fade hides a pixel's difference.
          await mine.clone?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: "both" }).finished.catch(() => {});
          mine.clone?.remove();
          if (flight === mine) flight = null;
        });
      }),
    );
  });

  // Once the list is out of sight: the new page is drawn before it's scrolled to its top, and
  // through a half-open cover that showed as a flash of the footer. (A frame more, for the cover.)
  let gone = false;
  const open = () => {
    if (gone) return;
    gone = true;
    removeEventListener("popstate", stop);
    requestAnimationFrame(() => setTimeout(go, 0));
  };
  const stop = () => (gone = true);
  addEventListener("popstate", stop, { once: true });
  void covered.then(open);
  setTimeout(open, COVER_MS * 3);
}

/** The picture in a tile, ready to fly. */
function copyPhoto(tile: HTMLElement) {
  const img = tile.querySelector<HTMLImageElement>("img:not([data-underlay])");
  if (!img) return [];
  const copy = document.createElement("img");
  copy.src = img.currentSrc || img.src;
  copy.alt = "";
  copy.decoding = "sync";
  return [copy];
}

/** The page as it's shown now, to fade away over the next one. Without its photo if that's flying. */
function copyPage(page: HTMLElement, flying: boolean) {
  const r = page.getBoundingClientRect();
  const copy = page.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("script, dialog").forEach((el) => el.remove());
  copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  copy.querySelectorAll("img").forEach((img) => (img.decoding = "sync"));
  if (flying) copy.querySelector<HTMLElement>(".product-photo")?.style.setProperty("visibility", "hidden");
  // It mustn't pass for the page itself (see `look` below).
  copy.querySelectorAll(".product-photo").forEach((el) => el.setAttribute("data-copy", ""));
  Object.assign(copy.style, { position: "absolute", top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px`, margin: "0" });
  copy.inert = true;
  return copy;
}

const cardTile = (sku: string) => {
  for (const card of document.querySelectorAll<HTMLElement>("[data-product-card]")) {
    if (card.dataset.sku !== sku) continue;
    const tile = card.querySelector<HTMLElement>("[data-tile]");
    const r = tile?.getBoundingClientRect();
    // On the screen, or nearly: not a card the list hasn't scrolled back to.
    if (tile && r && r.width && r.bottom > 0 && r.top < innerHeight) return tile;
  }
  return null;
};

/**
 * Back to the list: the product's photo flies to its card as the list shows through. `go` (the
 * breadcrumb) is called once the first frame is out, with the photo already heading for where the
 * card was; without it (the browser's back) the list is about to be drawn, and the photo sets off
 * for the card as soon as it is.
 */
function flyBack(go?: () => void) {
  const from = origin;
  if (!from || returning) return;
  returning = true;
  flight?.scrim.remove();
  flight?.clone?.remove();
  flight = null;
  showPhotos(true);
  const hero = document.querySelector<HTMLElement>(".product-photo");
  const r = hero?.getBoundingClientRect();
  const headerEnd = Math.max(0, document.querySelector(".shop-header")?.getBoundingClientRect().bottom ?? 0);
  const scrim = document.createElement("div");
  scrim.className = "open-scrim";
  scrim.setAttribute("aria-hidden", "true");
  let clone: HTMLElement | null = null;
  // Not from a photo that has been scrolled away.
  if (hero && from.hasImage && r && r.width && r.bottom > headerEnd + 40) {
    clone = document.createElement("div");
    clone.className = "open-photo";
    clone.setAttribute("aria-hidden", "true");
    Object.assign(clone.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
    clone.append(...copyPhoto(hero));
  }
  // The cover is the page being left, as it is on the screen, so nothing blinks: the list shows
  // through it as it fades.
  const page = hero?.closest<HTMLElement>("main, [role=status]");
  if (page) scrim.append(copyPage(page, !!clone));
  document.body.append(scrim, ...(clone ? [clone] : []));

  let tile: HTMLElement | null = null;
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    returning = false;
    removeEventListener("touchstart", end);
    if (tile) tile.style.visibility = "";
    scrim.remove();
    clone?.remove();
  };
  const at = (b: DOMRect) => `translate3d(${b.left + b.width / 2 - (r!.left + r!.width / 2)}px, ${b.top + b.height / 2 - (r!.top + r!.height / 2)}px, 0) scale(${b.width / r!.width})`;
  let flying: Promise<unknown> | null = null;
  const fly = (b: DOMRect) => {
    flying = clone!.animate([{ transform: "none" }, { transform: at(b) }], { duration: FLIGHT_BACK_MS, easing: EASE, fill: "both" }).finished.catch(() => {});
  };
  if (go) {
    if (clone && from.tile) fly(from.tile);
    requestAnimationFrame(() => setTimeout(go, 0));
  }

  const began = performance.now();
  const look = () => {
    if (over) return;
    // The list is drawn when the product's photo has gone from the page.
    const back = !document.querySelector(".product-photo:not([data-copy])") && here() === from.path;
    if (!back) return performance.now() - began > GIVE_UP_MS ? end() : requestAnimationFrame(look);
    // Put back where it was scrolled to, the card is there; if it isn't, the list simply fades in.
    tile = cardTile(from.sku);
    const b = tile?.getBoundingClientRect();
    if (clone && tile && b) {
      tile.style.visibility = "hidden";
      // Already on its way, to the right place? Otherwise it sets off now.
      if (!flying || !from.tile || Math.abs(from.tile.top - b.top) > 2 || Math.abs(from.tile.left - b.left) > 2) fly(b);
    } else if (clone) flying = clone.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "both" }).finished.catch(() => {});
    // A finger on the list wants the list.
    addEventListener("touchstart", end, { passive: true });
    const out = scrim.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: "ease-out", fill: "both" }).finished.catch(() => {});
    void Promise.all([flying, out]).then(async () => {
      if (over) return;
      if (tile) tile.style.visibility = "";
      await clone?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: "both" }).finished.catch(() => {});
      end();
    });
  };
  requestAnimationFrame(look);
}

/** The breadcrumb to the list they came from: back to it, where they were. False when that isn't the page before this one. */
export function backToList(path: string) {
  if (!cameFrom(path) || !opensWithMotion()) return false;
  flyBack(() => history.back());
  return true;
}

/** Watches the browser's own back. Before the page changes (it's the first to hear), so the product's photo is still there. */
export function watchBack() {
  const on = (e: PopStateEvent) => {
    popped = true;
    if (origin && here() === origin.path && origin.tucked) tuckAtOnce();
    if (returning) dropKept();
    else showKept();
    // The phone slides the page back itself (a swipe; on iPhones nearly always, and not all say so):
    // anything more would show the product again for a moment.
    if (returning || isIOS() || (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition) return;
    if (origin && here() === origin.path && document.querySelector(".product-photo") && opensWithMotion()) flyBack();
  };
  addEventListener("popstate", on, { capture: true });
  return () => removeEventListener("popstate", on, { capture: true });
}

/** The product's page (or its stand-in while it loads) is on the screen. */
export function productArrived(sku: string) {
  if (flight?.sku !== sku || flight.over) return;
  // One picture at a time: the page's waits for the one in flight to land on it.
  if (flight.clone) showPhotos(false);
  flight.arrive();
}

/** Said once for the page, not photo by photo (see globals.css), so none can be left hidden. */
function showPhotos(on: boolean) {
  document.documentElement.toggleAttribute("data-photo-flying", !on);
}
