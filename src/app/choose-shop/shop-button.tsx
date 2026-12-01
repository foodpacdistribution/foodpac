"use client";

import { useFormStatus } from "react-dom";
import { cx } from "@/components/ui";

export function ShopButton({ className, children }: { className?: string; children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className={cx("flex w-full items-center gap-3.5 rounded-xl p-3.5 text-left transition-[box-shadow,scale,opacity] hover:ring-leaf-700 active:scale-[0.985] disabled:opacity-60", className)}>
      {children}
    </button>
  );
}
