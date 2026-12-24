import "server-only";
import type { DB } from "@/lib/db";
import { posterPhotos } from "@/lib/shop";

/**
 * Photos for the home page (and the sign-in page beside its form): one product for each range's
 * tile, and `hero` more for the opening, from the ranges in turn, preferring ones not on the tiles.
 */
export async function heroPhotos(db: DB, ranges: string[], hero: number) {
  const photos = await posterPhotos(db, ranges, ranges.length + hero);
  const rangePhotos = ranges.flatMap((r) => photos.find((p) => p.category === r) ?? []);
  return { rangePhotos, heroPhotos: [...photos.filter((p) => !rangePhotos.includes(p)), ...rangePhotos].slice(0, hero) };
}
