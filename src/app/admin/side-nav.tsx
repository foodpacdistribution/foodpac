"use client";

import { BadgeDollarSign, BarChart3, Boxes, Building2, ChevronDown, ClipboardList, Factory, FileSpreadsheet, FileText, GalleryHorizontal, Gauge, HandCoins, Inbox, LayoutDashboard, LayoutGrid, Map, MapPinned, Megaphone, Menu as MenuIcon, MessageSquareText, Package, PackageCheck, PackagePlus, PackageSearch, QrCode, Radio, Receipt, RotateCcw, Scale, ScanText, ScrollText, Settings, ShoppingBag, ShoppingCart, Tags, Target, TicketPercent, TrendingUp, Truck, Undo2, Wallet, Warehouse, X, Zap } from "lucide-react";
import Link from "@/components/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Drawer } from "@/components/drawer";
import { LinkPending } from "@/components/client-ui";
import { cx } from "@/components/ui";
import type { Role } from "@/lib/db/schema";
import { SALES_PAGES } from "@/lib/auth/sales-pages";
import { useT } from "@/components/i18n";

const SECTIONS = [
  { title: "Overview", items: [{ href: "/admin", label: "Dashboard", icon: LayoutDashboard }] },
  {
    title: "Shop",
    items: [
      { href: "/admin/quotes", label: "Quotations", icon: FileText },
      { href: "/admin/sales", label: "Sales", icon: ShoppingBag },
      { href: "/admin/invoices", label: "Invoices", icon: Receipt },
      { href: "/admin/statements", label: "Statements", icon: ScrollText },
      { href: "/admin/carts", label: "Customer Carts", icon: ShoppingCart },
      { href: "/admin/products", label: "Products & Stock", icon: Boxes },
      { href: "/admin/categories", label: "Categories", icon: Tags },
      { href: "/admin/customer-returns", label: "Customer Returns", icon: RotateCcw },
      { href: "/admin/customer-credit", label: "Store Credit", icon: BadgeDollarSign },
      { href: "/admin/promo-codes", label: "Promo Codes", icon: TicketPercent, adminOnly: true },
    ],
  },
  {
    title: "Purchasing",
    items: [
      { href: "/admin/purchase-orders", label: "Purchase Orders", icon: ClipboardList },
      { href: "/admin/goods-receipts", label: "Goods Receipts", icon: PackagePlus },
      { href: "/admin/purchase-returns", label: "Purchase Returns", icon: Undo2 },
      { href: "/admin/inventory", label: "Inventory", icon: Warehouse },
      { href: "/admin/supplier-payments", label: "Supplier Payments", icon: Wallet },
      { href: "/admin/supplier-refunds", label: "Supplier Refunds", icon: HandCoins },
      { href: "/admin/suppliers", label: "Suppliers", icon: Factory },
    ],
  },
  {
    title: "Delivery",
    items: [
      { href: "/admin/orders", label: "Delivery Orders", icon: Package },
      { href: "/admin/shipments", label: "Shipments", icon: PackageCheck },
      { href: "/admin/dockets", label: "Driver Invoices", icon: ScanText },
      { href: "/admin/planner", label: "Route Planner", icon: Map },
      { href: "/quick-route", label: "Quick Route", icon: Zap },
      { href: "/admin/tracking", label: "Live Tracking", icon: Radio },
    ],
  },
  {
    title: "People",
    items: [
      { href: "/admin/pipeline", label: "Sales Pipeline", icon: Target },
      { href: "/admin/my-sales", label: "My Sales", icon: Gauge },
      { href: "/admin/catalog", label: "Catalogue", icon: LayoutGrid },
      { href: "/admin/customers", label: "Customers", icon: Building2 },
      { href: "/admin/price-matches", label: "Price Matches", icon: Scale },
      { href: "/admin/customer-map", label: "Customer Map", icon: MapPinned },
      { href: "/admin/leave-behind", label: "Leave-behind", icon: QrCode },
      { href: "/admin/sms", label: "Text Messages", icon: MessageSquareText },
      { href: "/admin/drivers", label: "Drivers", icon: Truck },
    ],
  },
  {
    title: "Analytics",
    items: [
      { href: "/admin/reports", label: "Sales Report", icon: TrendingUp },
      { href: "/admin/product-sales", label: "Product Sales", icon: PackageSearch },
      { href: "/admin/xero", label: "Xero Export", icon: FileSpreadsheet },
      { href: "/admin/history", label: "Delivery History", icon: BarChart3 },
    ],
  },
  {
    title: "Website",
    items: [
      { href: "/admin/posters", label: "Home Page Posters", icon: GalleryHorizontal },
      { href: "/admin/notices", label: "Customer Notices", icon: Megaphone },
      { href: "/admin/enquiries", label: "Enquiries", icon: Inbox },
    ],
  },
  { title: "System", items: [{ href: "/admin/settings", label: "Settings", icon: Settings, adminOnly: true }] },
];

/** Counts shown next to menu items, by link. */
export type NavBadges = Partial<Record<string, number>>;

/**
 * Counts that mean "something needs you" are red; the rest are plain to-do counts. Deliveries
 * not yet on a shipment are normal every morning, so that count isn't an alarm. A price match
 * waiting holds up a store a salesperson is signing, so it is.
 */
const URGENT = new Set(["/admin/sales", "/admin/customer-returns", "/admin/enquiries", "/admin/price-matches"]);

export type NavItem = (typeof SECTIONS)[number]["items"][number];

/** The menu this role sees: sales staff only get the pipeline and customer map; Settings is admin only. */
export function navFor(role: Role) {
  const allowed = (i: NavItem) => (role === "sales" ? SALES_PAGES.includes(i.href) : !("adminOnly" in i) || role === "admin");
  return SECTIONS.map((s) => ({ ...s, items: s.items.filter(allowed) })).filter((s) => s.items.length);
}

const COLLAPSED_KEY = "dp.nav.collapsed";

function useCollapsed() {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      // Restored after the first paint, so the server and browser render the same menu.
      if (Array.isArray(saved) && saved.length) queueMicrotask(() => setCollapsed(saved));
    } catch {
      // Storage blocked: every section starts open.
    }
  }, []);
  const toggle = (title: string) =>
    setCollapsed((c) => {
      const next = c.includes(title) ? c.filter((t) => t !== title) : [...c, title];
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  return [collapsed, toggle] as const;
}

function Badge({ href, n, className }: { href: string; n: number; className?: string }) {
  return (
    <span
      className={cx(
        "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
        URGENT.has(href) ? "bg-red-500 text-white" : "bg-slate-200/80 text-slate-600",
        className,
      )}
    >
      {n}
    </span>
  );
}

/** `footer`: shown at the bottom of the phone menu (the theme switch). */
export function SideNav({ role, mobile, badges = {}, footer }: { role: Role; mobile?: boolean; badges?: NavBadges; footer?: React.ReactNode }) {
  const pathname = usePathname();
  const tr = useT();
  const [collapsed, toggle] = useCollapsed();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const isActive = (href: string) => (href === "/admin" ? pathname === "/admin" : pathname.startsWith(href));
  const count = (href: string) => badges[href] || 0;
  const sections = navFor(role);
  // Close the phone menu once a page is picked.
  useEffect(() => {
    queueMicrotask(() => setMenuOpen(false));
  }, [pathname]);
  // A page low in a long menu (Route Planner, Settings): keep its entry in view.
  useEffect(() => {
    if (mobile) return;
    document.querySelector('[data-side-nav] [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [pathname, mobile]);

  const list = (opts: { foldable: boolean; roomy?: boolean; onNavigate?: () => void }) => (
    <div className="space-y-2">
      {sections.map((section) => {
        const hasActive = section.items.some((i) => isActive(i.href));
        const single = section.items.length === 1 && section.title === "Overview";
        const open = !opts.foldable || single || hasActive || !collapsed.includes(section.title);
        const hidden = section.items.reduce((n, i) => n + count(i.href), 0);
        const urgentHidden = section.items.some((i) => URGENT.has(i.href) && count(i.href));
        return (
          <div key={section.title}>
            {!single && (
              <button
                type="button"
                onClick={() => opts.foldable && !hasActive && toggle(section.title)}
                aria-expanded={open}
                className="flex w-full items-center gap-1 rounded px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400 transition-colors duration-150 hover:text-slate-600"
              >
                {tr(section.title)}
                {opts.foldable && !open && hidden > 0 && (
                  <span className={cx("ml-1 rounded-full px-1.5 text-[10px] tracking-normal", urgentHidden ? "bg-red-500 text-white" : "bg-slate-200/80 text-slate-600")}>{hidden}</span>
                )}
                {opts.foldable && !hasActive && <ChevronDown className={cx("ml-auto size-3 transition-transform duration-200", !open && "-rotate-90")} />}
              </button>
            )}
            {/* Folds open and shut smoothly (its height animates; nothing jumps). */}
            <div className={cx("grid transition-[grid-template-rows] duration-200 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")} inert={!open}>
              <div className="min-h-0 space-y-px overflow-hidden">
                {section.items.map(({ href, label, icon: Icon }) => (
                  <Link
                    key={href}
                    href={href}
                    onClick={opts.onNavigate}
                    aria-current={isActive(href) ? "page" : undefined}
                    className={cx(
                      "relative flex items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] transition-[background-color,color,box-shadow] duration-200",
                      opts.roomy ? "py-2.5" : "py-[7px]",
                      // The current page: a brighter drop of glass and darker text.
                      isActive(href) ? "glass-pill font-medium text-slate-900" : "text-slate-600 hover:bg-white/55 hover:text-slate-900 active:bg-white/70",
                    )}
                  >
                    <Icon className={cx("size-4 shrink-0 transition-colors duration-150", isActive(href) ? "text-slate-800" : "text-slate-400")} />
                    {tr(label)}
                    {count(href) > 0 && <Badge href={href} n={count(href)} className="ml-auto" />}
                    <LinkPending className="ml-auto" />
                  </Link>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  if (mobile) {
    const current = sections.flatMap((s) => s.items).find((i) => isActive(i.href));
    const total = sections.flatMap((s) => s.items).reduce((n, i) => n + count(i.href), 0);
    return (
      <>
        <div className="flex items-center gap-2 px-3 pb-2">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-expanded={menuOpen}
            className="glass-pill flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-medium text-slate-700 transition-transform duration-150 active:scale-[0.97]"
          >
            <MenuIcon className="size-4" /> {tr("Menu")}
            {total > 0 && <span className="rounded-full bg-slate-100 px-1.5 text-[10px] font-semibold text-slate-600 tabular-nums">{total}</span>}
          </button>
          {current && (
            <span className="flex min-w-0 items-center gap-1.5 truncate text-sm text-slate-500">
              <current.icon className="size-4 shrink-0" /> <span className="truncate">{tr(current.label)}</span>
            </span>
          )}
        </div>
        <Drawer open={menuOpen} onClose={closeMenu} label={tr("Menu")} className="glass rounded-r-3xl px-3 pt-[max(env(safe-area-inset-top),0.75rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)] text-slate-600">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-sm font-semibold text-slate-900">{tr("Menu")}</span>
            <button type="button" onClick={closeMenu} className="grid size-10 place-items-center rounded-full text-slate-500 transition-colors hover:bg-white/60 active:bg-white/80" aria-label={tr("Close")}>
              <X className="size-5" />
            </button>
          </div>
          {/* Closes on tap, before the next page has loaded, so the menu never seems stuck. */}
          {list({ foldable: false, roomy: true, onNavigate: closeMenu })}
          {footer && <div className="mt-4 border-t border-slate-900/[0.06] px-1 pt-4">{footer}</div>}
        </Drawer>
      </>
    );
  }

  return (
    <nav data-side-nav className="flex-1 overflow-y-auto px-3 py-1">
      {list({ foldable: true })}
    </nav>
  );
}
