"use client";

import { Check, LogIn, UserRoundCog } from "lucide-react";
import { useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { leaveCustomer, openAsCustomer } from "@/app/actions/auth";
import { NO_SIGNAL } from "@/app/(site)/no-signal";
import { ACTING_COOKIE } from "@/lib/shop-cookie";
import { Toast } from "./client-ui";
import { T, useT } from "./i18n";
import { btn, cx, Spinner } from "./ui";

/** Set as the button is pressed, so only the shop page that opens from it fades in (not every page after). */
let opening = false;

/** Back office: opens the customer's account in the shop, to fill their list or cart for them. */
export function OpenAsCustomer({ customerId, size = "md", className }: { customerId: string; size?: "sm" | "md"; className?: string }) {
  const tr = useT();
  const [state, action, pending] = useActionState(async () => {
    opening = true;
    const r = await openAsCustomer(customerId).catch((e: unknown) => {
      // Opening the shop comes back this way too (a redirect): Next's to handle. Anything else is no signal.
      if (e && typeof e === "object" && "digest" in e) throw e;
      return { ok: false as const, error: NO_SIGNAL };
    });
    // Still here: the next shop page opened isn't this one.
    if (r && !r.ok) opening = false;
    return r;
  }, undefined);
  // The answer already shown as a message.
  const [seen, setSeen] = useState<typeof state>(undefined);
  const failed = state && !state.ok && state !== seen ? state : null;
  return (
    <form action={action} className={cx("inline-flex", className)}>
      <button type="submit" disabled={pending} aria-busy={pending} title={tr("Shop as this customer: fill their list or cart for them")} className={btn("secondary", size, size === "sm" ? "h-9 w-full" : undefined)}>
        {/* The icon's place is kept, so nothing moves while it opens. */}
        {pending ? <Spinner className={size === "sm" ? "size-3.5" : "size-4"} /> : <LogIn className={size === "sm" ? "size-3.5" : "size-4"} />}
        {tr("Open their account")}
      </button>
      {/* At the page's root: a card in the list would hold it inside itself. */}
      <Toast float toast={failed && { id: 1, text: failed.error, tone: "warn" }} onDone={() => setSeen(state)} />
    </form>
  );
}

const actingNow = () => new RegExp(`(?:^|; )${ACTING_COOKIE}=([^;]+)`).exec(document.cookie)?.[1] ?? "";

/**
 * For staff in the shop: whose account they have open, always in view under the menu, and the way
 * out. Also keeps tabs honest: one left open on another customer (or on their own account) reloads
 * when it's come back to, so nothing goes into the wrong cart. Shows nothing with no account open.
 */
export function ActingStrip({ shop, className = "max-w-6xl sm:px-6" }: { shop: { id: string; code: string; name: string } | null; /** The width of the page it's on. */ className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const id = shop?.id ?? "";

  useEffect(() => {
    // What this page was drawn with; only a change since then reloads it.
    const was = actingNow();
    const check = () => {
      if (document.visibilityState === "visible" && actingNow() !== was) window.location.reload();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, [id]);

  useLayoutEffect(() => {
    if (!opening) return;
    opening = false;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Opacity alone: the browser does it without laying out or painting the page again, and the page's fixed bars stay put.
    box.current?.closest(".shop")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
  }, []);

  if (!shop) return null;
  return (
    <div ref={box} className="shop-strip border-t border-amber-300/60 bg-amber-100">
      <div className={cx("mx-auto flex h-10 items-center gap-2 px-4 text-xs text-amber-950", className)}>
        <UserRoundCog className="size-4 shrink-0 text-amber-700" />
        <span className="min-w-0 truncate">
          <span className="max-sm:sr-only">
            <T>{"In the account of"}</T>{" "}
          </span>
          <strong className="font-semibold">{shop.name}</strong> <span className="font-mono text-amber-950/60">{shop.code}</span>
        </span>
        <form action={leaveCustomer} className="ml-auto shrink-0">
          <LeaveButton />
        </form>
      </div>
    </div>
  );
}

function LeaveButton() {
  const tr = useT();
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending} aria-label={tr("Done, back to customer")} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-amber-950 px-3 font-semibold text-white transition-[background-color,scale] hover:bg-amber-900 active:scale-95 disabled:opacity-70">
      {pending ? <Spinner className="size-3.5" /> : <Check className="size-3.5" />}
      {/* Phones: the customer's name needs the room. */}
      <span className="sm:hidden">{tr("Done")}</span>
      <span className="max-sm:hidden">{tr("Done, back to customer")}</span>
    </button>
  );
}
