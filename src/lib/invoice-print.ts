/** How many invoices one print run takes: their ids go in the page's address, which has a length limit. */
export const MAX_PRINT = 200;

/**
 * The page that prints these invoices one after another, in the order given. `ids` are sales
 * orders, or with `by: "deliveries"` the delivery orders made from them.
 */
export function printInvoicesHref(by: "ids" | "deliveries", ids: string[]) {
  return `/admin/sales/invoices?${by}=${ids.join(",")}&print=1`;
}

/** The PDF of these sales orders' pick lists, one after another in the order given. */
export function pickListsHref(ids: string[]) {
  return `/admin/sales/picklist/pdf?ids=${ids.join(",")}`;
}

/** The ids in the print page's address: well-formed, each once, in order, at most MAX_PRINT. */
export function printIds(param: string | string[] | undefined) {
  const list = (Array.isArray(param) ? param.join(",") : (param ?? "")).toLowerCase().split(",");
  return [...new Set(list.filter((x) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x)))].slice(0, MAX_PRINT);
}
