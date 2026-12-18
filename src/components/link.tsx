"use client";

import NextLink from "next/link";
import { type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useRouter } from "next/navigation";
import { type ComponentProps, useEffect, useRef } from "react";

type Props = ComponentProps<typeof NextLink>;

/** The pointer has rested on the link this long: it's meant, not just passed over while scrolling. */
const REST_MS = 100;
const FULL = { kind: "full" } as Parameters<AppRouterInstance["prefetch"]>[1];

/**
 * next/link that loads the destination page ahead only when the mouse rests on the link, so the
 * server round trip is mostly done by the time the click lands. Links merely in view load nothing:
 * every one is a request to the server (scrolling the product list once made over 120), and they
 * were all made again whenever the page refreshed. Fingers get no loading ahead either: a tap is
 * over before it would help. `prefetch={false}` turns it off for a link.
 * Clicks are tagged "nav" so the shop's page transition can tell them from other updates.
 */
export default function Link({ prefetch, onPointerEnter, onPointerLeave, ...props }: Props) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { href } = props;
  const ours = typeof href === "string" && href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/api/") && !props.target;
  return (
    <NextLink
      {...props}
      transitionTypes={props.transitionTypes ?? ["nav"]}
      prefetch={false}
      onPointerEnter={(e) => {
        onPointerEnter?.(e);
        if (!ours || prefetch === false || e.pointerType !== "mouse") return;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => router.prefetch(href, FULL), REST_MS);
      }}
      onPointerLeave={(e) => {
        onPointerLeave?.(e);
        clearTimeout(timer.current);
      }}
    />
  );
}
