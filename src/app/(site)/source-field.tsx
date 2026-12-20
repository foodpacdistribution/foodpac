"use client";

import { useSyncExternalStore } from "react";
import { visitSource } from "@/lib/visit-source";

const never = () => () => {};

/** Passes on which ad or search brought them, with the sign-up or contact form it's in. */
export function SourceField() {
  const source = useSyncExternalStore(never, visitSource, () => "");
  return <input type="hidden" name="source" value={source} />;
}
