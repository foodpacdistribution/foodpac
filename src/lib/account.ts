// Account helpers shared by server pages and the client account menu.

export type AccountLink = { href: string; label: string };

export const ROLE_LABEL = { admin: "Admin", dispatcher: "Dispatcher", sales: "Salesperson", driver: "Driver", customer: "Customer" } as const;

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** Links for each role's menu; `acting` while office staff have a customer's account open in the shop. */
export function accountLinks(role: keyof typeof ROLE_LABEL, acting = false): AccountLink[] {
  if (acting) return [...accountLinks("customer").filter((l) => l.href !== "/portal/profile"), { href: "/admin", label: "Back office" }];
  if (role === "customer")
    return [
      { href: "/portal", label: "My account" },
      { href: "/portal/orders", label: "My orders" },
      { href: "/portal/list", label: "My list" },
      { href: "/portal/deliveries", label: "Track deliveries" },
      { href: "/portal/invoices", label: "Invoices & payments" },
      { href: "/portal/profile", label: "Profile & password" },
    ];
  if (role === "driver")
    return [
      { href: "/driver", label: "Today's route" },
      { href: "/quick-route", label: "Quick route" },
      { href: "/account", label: "Profile & password" },
    ];
  if (role === "sales")
    return [
      { href: "/admin/pipeline", label: "Sales pipeline" },
      { href: "/account", label: "Profile & password" },
    ];
  return [
    { href: "/admin", label: "Back office" },
    { href: "/admin/pipeline", label: "Sales pipeline" },
    { href: "/admin/sales", label: "Sales" },
    { href: "/admin/planner", label: "Route planner" },
    ...(role === "admin" ? [{ href: "/cart", label: "Cart" }, { href: "/portal/orders", label: "My shop orders" }] : []),
    { href: "/account", label: "Profile & password" },
  ];
}
