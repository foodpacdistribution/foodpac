import { heroPhotos } from "@/app/(site)/hero-photos";
import { categoryCounts, stockedCategories } from "@/app/(site)/live-categories";
import { ProductImage } from "@/app/(site)/shop-ui";
import { getDb } from "@/lib/db";

const WALL = "grid grid-cols-3 gap-3";
const N = 6;

/** The same six products as at the top of the home page, for company beside the form. */
export async function LoginPhotos() {
  // Only decoration: signing in never depends on it.
  const photos = await load().catch(() => []);
  if (photos.length < N) return null;
  return (
    <div aria-hidden className={WALL}>
      {photos.map((p) => (
        <ProductImage key={p.id} p={p} sizes="180px" className="aspect-square rounded-lg" />
      ))}
    </div>
  );
}

async function load() {
  const db = await getDb();
  const ranges = stockedCategories(await categoryCounts(db)).map((r) => r.title);
  return (await heroPhotos(db, ranges, N)).heroPhotos;
}

/** The photos' places until they arrive, so nothing moves when they do. */
export function LoginPhotosPlaceholder() {
  return (
    <div aria-hidden className={WALL}>
      {Array.from({ length: N }, (_, i) => (
        <div key={i} className="aspect-square rounded-lg bg-[#f1ebdf]" />
      ))}
    </div>
  );
}
