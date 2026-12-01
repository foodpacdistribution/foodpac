// Phones: opening a product. The card's photo flies to its place at the top of the product's page
// while the page is put together underneath. Only transform and opacity move, so the phone's
// graphics chip runs it by itself: it starts with the tap and keeps going however busy the page is.
// (A browser view transition has to freeze the screen and photograph a long list first.)

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const FLIGHT_MS = 380;
/** The page isn't here after this long: stop covering it. */
const GIVE_UP_MS = 6000;

type Flight = { sku: string; scrim: HTMLElement; clone: HTMLElement | null; landed: Promise<unknown>; arrive: () => void };
let flight: Flight | null = null;

/** Phones and tablets held upright, unless movement is turned down. */
export const opensWithMotion = () => matchMedia("(max-width: 639px)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches && "animate" in Element.prototype;

/**
 * Starts the flight from a card, and calls `go` (which opens the page) once it's on the screen.
 * `tile` is the card's photo tile; without a photo the page just fades in.
 */
export function openProduct(sku: string, tile: HTMLElement | null, hasImage: boolean, go: () => void) {
  flight?.scrim.remove();
  flight?.clone?.remove();
  showPhotos(true);
  const header = document.querySelector<HTMLElement>(".shop-header");
  // Where the header ends once the page is at its top: it's shown whole there.
  const top = header?.offsetHeight ?? 0;
  const shown = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);

  const scrim = document.createElement("div");
  scrim.className = "open-scrim";
  scrim.setAttribute("aria-hidden", "true");
  scrim.style.top = `${Math.min(shown, top)}px`;

  let clone: HTMLElement | null = null;
  let landed: Promise<unknown> = Promise.resolve();
  const from = tile?.getBoundingClientRect();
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
    const img = tile.querySelector("img");
    if (img) {
      const copy = document.createElement("img");
      copy.src = img.currentSrc || img.src;
      copy.alt = "";
      copy.decoding = "sync";
      clone.append(copy);
    }
    const s = from.width / width;
    const dx = from.left + from.width / 2 - width / 2;
    const dy = from.top + from.height / 2 - (y + height / 2);
    document.body.append(scrim, clone);
    landed = clone.animate([{ transform: `translate3d(${dx}px, ${dy}px, 0) scale(${s})` }, { transform: "none" }], { duration: FLIGHT_MS, easing: EASE, fill: "both" }).finished.catch(() => {});
  } else document.body.append(scrim);
  scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out", fill: "both" });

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
          showPhotos(true);
          // The same picture is underneath by now; a short fade hides a pixel's difference.
          await mine.clone?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: "both" }).finished.catch(() => {});
          mine.clone?.remove();
          if (flight === mine) flight = null;
        });
      }),
    );
  });

  // The first frame goes out before the page starts being built.
  requestAnimationFrame(() => setTimeout(go, 0));
}

/** The product's page (or its stand-in while it loads) is on the screen. */
export function productArrived(sku: string) {
  if (flight?.sku !== sku) return;
  // One picture at a time: the page's waits for the one in flight to land on it.
  if (flight.clone) showPhotos(false);
  flight.arrive();
}

function showPhotos(on: boolean) {
  document.querySelectorAll<HTMLElement>(".product-photo").forEach((el) => (el.style.visibility = on ? "" : "hidden"));
}
