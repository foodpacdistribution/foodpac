"use client";

import Link from "@/components/link";
import { backToList } from "./open-motion";

/** A breadcrumb up to a list. On phones, when it's the list they came from, back to it where they were. */
export function ListCrumb({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        if (backToList(href)) e.preventDefault();
      }}
    >
      {children}
    </Link>
  );
}
