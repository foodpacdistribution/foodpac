import { cx } from "@/components/ui";
import { FULL_SHEET_CM } from "./cuts";

/** A clean picture of our nori, 604 × 572. */
export const SHEET = "/nori/sheet.jpg";

/** A sheet cut to `cm`: the same picture each time, cut off at that length. Give it a width or a height. */
export function SheetCut({ cm, className }: { cm: number; className?: string }) {
  return (
    <div className={cx("relative overflow-hidden", className)} style={{ aspectRatio: `${604 * Math.min(1, cm / FULL_SHEET_CM)} / 572` }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- sized by its height, which next/image can't do */}
      <img src={SHEET} alt="" className="absolute top-0 left-0 h-full w-auto max-w-none mix-blend-multiply" />
    </div>
  );
}
