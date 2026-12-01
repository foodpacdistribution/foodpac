export type LiveScope = "admin" | "tracking" | "driver" | "customer";

/** How often each kind of screen asks whether anything changed. Every ask is a request to the server. */
const EVERY_MS: Record<LiveScope, number> = { admin: 30_000, tracking: 20_000, driver: 30_000, customer: 30_000 };
const MINUTE = 60_000;

/**
 * The wait until a screen's next check. One nobody has touched for a few minutes asks less often,
 * and one left open for an hour hardly at all; touching it checks at once (components/live-refresh).
 * Drivers' phones keep their pace, and the live map (often left up on the wall) never goes quiet.
 */
export function nextCheckMs(scope: LiveScope, untouchedMs: number) {
  const base = EVERY_MS[scope];
  if (scope === "driver") return base;
  if (untouchedMs >= 60 * MINUTE && scope !== "tracking") return 5 * MINUTE;
  return untouchedMs >= 3 * MINUTE ? Math.max(base, MINUTE) : base;
}
