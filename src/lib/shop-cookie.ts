/**
 * The shop this device is ordering for, readable by the page (it's only an id, and decides nothing:
 * the signed session does). A tab left open on another shop sees it has changed and reloads.
 */
export const SHOP_COOKIE = "shop";

/**
 * The customer whose account office staff have open in the shop on this device (an id; absent for
 * none). Like SHOP_COOKIE it decides nothing: it only lets other tabs see that it has changed.
 */
export const ACTING_COOKIE = "acting";
