"use client";

import { ChartColumn, Clock, Download, Eye, EyeOff, FileUp, ImageIcon, ImageUp, PackageMinus, PackagePlus, Pencil, Percent, Phone, Plus, Search, Star, Tag, Trash2 } from "lucide-react";
import Link from "@/components/link";
import { useDeferredValue, useEffect, useMemo, useState, useTransition } from "react";
import { LoadMore, usePaged } from "@/components/load-more";
import { adjustStock, bulkProducts, deleteProduct, type ProductBulkOp, saveProduct } from "@/app/actions/products";
import { FormError, Modal, SubmitButton, Toast, type ToastMessage, KeptForm, useKeptForm } from "@/components/client-ui";
import { Badge, btn, Card, cx, EmptyState, Field, inputCls, PageHeader } from "@/components/ui";
import { aud, GST_RATE } from "@/lib/money";
import { prettyDate } from "@/lib/dates";
import { LOW_STOCK } from "@/lib/stock";
import { cartonCost, cartonPrice, cartonSize, formatCartons, perCarton } from "@/lib/stock-units";
import { TEMPLATE_HEADERS, toCsv } from "@/lib/product-import";
import { useT } from "@/components/i18n";
import { ImageInput } from "@/components/image-input";

type Product = {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category: string;
  /** Who we buy it from; null = not picked yet. */
  supplierId: string | null;
  description: string;
  packSize: string;
  unit: string;
  priceCents: number;
  /** The cost typed in on the product (cents ex GST). */
  costCents: number | null;
  /** A whole carton's own price and cost, ex GST; null = a pack's × the packs in it. */
  cartonPriceCents: number | null;
  cartonCostCents: number | null;
  /** The cost margins are worked out from: goods received first, then the one typed in, then the last purchase order. */
  cost: { cents: number; source: "received" | "manual" | "ordered" } | null;
  gst: boolean;
  minQty: number;
  stock: number;
  featured: boolean;
  active: boolean;
  hasImage: boolean;
  /** Versioned, so a new photo shows straight away. */
  imageUrl: string | null;
  /** Orders waiting for this product, oldest first. */
  waiting: Waiting[];
};

type Supplier = { id: string; name: string; active: boolean };

type Waiting = { orderId: string; number: string; customer: string; phone: string | null; qty: number; deliveryDate: string };
const waitingQty = (p: Product) => p.waiting.reduce((n, w) => n + w.qty, 0);


type ActionResult = { ok: boolean; message?: string; error?: string };
const toastFor = (r: ActionResult): ToastMessage => ({ id: Date.now(), text: r.ok ? (r.message ?? "Updated") : (r.error ?? "Something went wrong"), tone: r.ok ? "ok" : "warn" });

export function ProductsClient({
  products,
  categories,
  suppliers,
  isAdmin,
  initialQuery = "",
  initialCategory = "",
}: {
  products: Product[];
  categories: string[];
  suppliers: Supplier[];
  isAdmin: boolean;
  /** From ?q= (e.g. a back-office search result). */
  initialQuery?: string;
  /** From ?category= (a category's product count on Products → Categories). */
  initialCategory?: string;
}) {
  const tr = useT();
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState<"all" | "instock" | "low" | "out" | "waiting" | "inactive">("all");
  const [showWaiting, setShowWaiting] = useState<Product | null>(null);
  const [category, setCategory] = useState(initialCategory);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const deferredQ = useDeferredValue(q);
  const shown = useMemo(() => {
    const s = deferredQ.trim().toLowerCase();
    return products.filter(
      (p) =>
        (filter === "all" || (filter === "instock" ? p.stock > 0 : filter === "low" ? p.active && p.stock <= LOW_STOCK : filter === "out" ? p.active && p.stock <= 0 : filter === "waiting" ? p.waiting.length > 0 : !p.active)) &&
        (!category || p.category === category) &&
        (!s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s) || p.barcode?.includes(s)),
    );
  }, [products, deferredQ, filter, category]);
  // Hundreds of products: drawn a page at a time (both the phone cards and the table).
  const paged = usePaged(shown, `${deferredQ}|${filter}|${category}`);
  const low = products.filter((p) => p.active && p.stock <= LOW_STOCK).length;
  const hidden = products.filter((p) => !p.active).length;
  // Still in the shop with nothing to sell: discontinued lines can be selected here and hidden.
  const out = products.filter((p) => p.active && p.stock <= 0).length;
  const inStock = products.filter((p) => p.stock > 0).length;
  const waitingCount = products.filter((p) => p.waiting.length > 0).length;
  // In menu order (Products → Categories), only those with products.
  const usedCategories = useMemo(() => categories.filter((c) => products.some((p) => p.category === c)), [categories, products]);
  // Only rows still on screen count as selected, so a filter change can't act on hidden rows.
  const ids = shown.filter((p) => selected.has(p.id)).map((p) => p.id);
  const allShown = shown.length > 0 && shown.every((p) => selected.has(p.id));
  // A new set each time, the old one left as it was: React may run this twice (and does in development).
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const supplierNames = useMemo(() => new Map(suppliers.map((s) => [s.id, s.name])), [suppliers]);
  const report = (r: ActionResult) => setToast(toastFor(r));

  const bulk = (op: ProductBulkOp) =>
    start(async () => {
      const r = await bulkProducts(ids, op);
      report(r);
      if (r.ok && op.kind === "delete") setSelected(new Set());
    });

  const remove = async (p: Product) => {
    if (!confirm(tr("Delete {name} ({sku})?\n\nIt leaves the shop, carts and customer price lists. Past orders keep its name and SKU.", { name: p.name, sku: p.sku }))) return;
    const r = await deleteProduct(p.id);
    report(r);
  };

  return (
    <>
      <PageHeader
        title={tr("Products & Stock")}
        subtitle={tr("What customers can order in the online shop. Stock is reserved when an order is placed and returned if it's cancelled.")}
        actions={
          <>
            {shown.length > 0 && (
              // Exports what's on screen: pick "In stock", a category or a search first to export just those.
              <button className={btn("secondary")} onClick={() => exportCsv(shown)} title={tr("Exports the products shown. Edit in Excel and import again to update in bulk")}>
                <Download className="size-4" /> {" "}{shown.length === products.length ? tr("Export CSV") : tr("Export CSV ({n})", { n: shown.length })}</button>
            )}
            <Link href="/admin/categories" className={btn("secondary")}>
              <Tag className="size-4" /> {tr("Categories")}
            </Link>
            <Link href="/admin/products/import" className={btn("secondary")}>
              <FileUp className="size-4" /> {" "}{tr("Import")}</Link>
            <Link href="/admin/inventory/shipped" className={btn("secondary")} title={tr("Take the goods on the old system's invoices off stock")}>
              <PackageMinus className="size-4" /> {" "}{tr("Shipped invoices")}</Link>
            <Link href="/admin/products/photos" className={btn("secondary")}>
              <ImageUp className="size-4" /> {" "}{tr("Upload photos")}</Link>
            <button className={btn("primary")} onClick={() => setEditing("new")}>
              <Plus className="size-4" /> {" "}{tr("Add product")}</button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search name, SKU, barcode")} className={cx(inputCls, "pl-9")} />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={cx(inputCls, "sm:w-56")} aria-label={tr("Category")}>
          <option value="">{tr("All categories")}</option>
          {usedCategories.map((c) => (
            <option key={c} value={c}>
              {tr(c)}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-1">
          {(["all", "instock", "low", "out", "waiting", "inactive"] as const).map((f) =>
            (f === "waiting" && !waitingCount) || (f === "out" && !out) ? null : (
              <button key={f} onClick={() => setFilter(f)} className={cx(btn(filter === f ? "primary" : "ghost", "sm"), f === "waiting" && filter !== f && "text-red-600")}>
                {f === "all" ? tr(`All (${products.length})`) : f === "instock" ? tr("In stock ({n})", { n: inStock }) : f === "low" ? tr(`Low stock (${low})`) : f === "out" ? tr("Out of stock ({n})", { n: out }) : f === "waiting" ? tr("Waiting for stock ({n})", { n: waitingCount }) : tr(`Hidden (${hidden})`)}
              </button>
            ),
          )}
        </div>
      </div>

      {ids.length > 0 && (
        <div className="sticky top-28 z-20 mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-1 text-xs font-semibold text-blue-900">{tr("{n} selected", { n: ids.length })}</span>
          <button disabled={pending} onClick={() => bulk({ kind: "active", value: true })} className={btn("secondary", "sm")}>
            <Eye className="size-3.5" /> {tr("Show in shop")}
          </button>
          <button disabled={pending} onClick={() => bulk({ kind: "active", value: false })} className={btn("secondary", "sm")}>
            <EyeOff className="size-3.5" /> {tr("Hide")}
          </button>
          <button disabled={pending} onClick={() => bulk({ kind: "featured", value: true })} className={btn("secondary", "sm")}>
            <Star className="size-3.5" /> {tr("Feature")}
          </button>
          <button disabled={pending} onClick={() => bulk({ kind: "featured", value: false })} className={btn("secondary", "sm")}>
            {tr("Unfeature")}
          </button>
          <label className={cx(btn("secondary", "sm"), "relative")}>
            <Tag className="size-3.5" /> {tr("Move to category")}
            <select
              disabled={pending}
              value=""
              onChange={(e) => e.target.value && bulk({ kind: "category", value: e.target.value })}
              className="absolute inset-0 cursor-pointer opacity-0"
              aria-label={tr("Move to category")}
            >
              <option value="">{tr("Move to category")}</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {tr(c)}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={pending}
            className={btn("secondary", "sm")}
            onClick={() => {
              const v = prompt(tr("Change prices by what percent? e.g. 5 for +5%, -10 for -10%"));
              if (v?.trim()) bulk({ kind: "price", percent: Number(v.replace("%", "")) });
            }}
          >
            <Percent className="size-3.5" /> {tr("Price")}
          </button>
          {isAdmin && (
            <button
              disabled={pending}
              className={btn("danger", "sm")}
              onClick={() => confirm(tr("Permanently delete {n} products? Past orders keep their names and SKUs.", { n: ids.length })) && bulk({ kind: "delete" })}
            >
              <Trash2 className="size-3.5" /> {tr("Delete")}
            </button>
          )}
          <button className={cx(btn("ghost", "sm"), "ml-auto")} onClick={() => setSelected(new Set())}>
            {tr("Clear")}
          </button>
        </div>
      )}

      {products.length === 0 ? (
        <Card>
          <EmptyState icon={PackagePlus} title={tr("No products yet")}>
            {tr("Add your range so customers can order online, one by one or")}{" "}
            <Link href="/admin/products/import" className="font-medium text-blue-700 hover:underline">
              {tr("all at once from a spreadsheet")}</Link>
            .
          </EmptyState>
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState icon={Search} title={tr("No products match")}>{tr("Try another search or filter.")}</EmptyState>
        </Card>
      ) : (
        <>
          {/* Phones: one card per product. */}
          <div className="space-y-2 md:hidden">
            <label className="flex items-center gap-2 px-1 text-xs text-slate-500">
              <input type="checkbox" checked={allShown} onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((p) => p.id)) : new Set())} />
              {tr("Select all")} ({shown.length})
            </label>
            {paged.visible.map((p) => (
              <Card key={p.id} className={cx("p-3", !p.active && "opacity-60", selected.has(p.id) && "ring-2 ring-blue-400")}>
                <div className="flex gap-3">
                  <input type="checkbox" aria-label={`Select ${p.name}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} className="mt-1" />
                  <Thumb p={p} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium leading-snug text-slate-900">{p.name}</p>
                    <p className="text-xs text-slate-500">
                      {p.sku} · {tr(p.category)}
                    </p>
                    <SupplierNote name={p.supplierId && supplierNames.get(p.supplierId)} />
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold tabular-nums">{aud(p.priceCents)}</span>
                      <MarginNote p={p} />
                      <span className={cx("text-xs font-semibold tabular-nums", stockTone(p.stock))}>
                        {tr("Stock")} {p.stock}
                        {cartonSize(p.packSize, p.unit) && p.stock > 0 && <span className="font-normal text-slate-500"> ({formatCartons(p.stock, cartonSize(p.packSize, p.unit))})</span>}
                      </span>
                      {p.waiting.length > 0 && <WaitingChip p={p} onClick={() => setShowWaiting(p)} />}
                      {p.featured && <Badge tone="violet">{tr("Featured")}</Badge>}
                      {!p.active && <Badge>{tr("Hidden")}</Badge>}
                    </div>
                    <CartonNote p={p} className="mt-0.5 text-xs" />
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-1.5 border-t border-line pt-2">
                  <StockAdjust id={p.id} onResult={setToast} />
                  <Link href={`/admin/product-sales?product=${p.id}`} className={cx(btn("ghost", "icon"), "ml-auto")} title={tr("Sales of this product")} aria-label={tr("Sales of this product")}>
                    <ChartColumn className="size-4" />
                  </Link>
                  <button className={btn("ghost", "icon")} onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                    <Pencil className="size-4" />
                  </button>
                  {isAdmin && (
                    <button className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")} aria-label={`Delete ${p.name}`} onClick={() => remove(p)}>
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>
              </Card>
            ))}
            <LoadMore remaining={paged.remaining} onMore={paged.more} />
          </div>

          {/* Tablets and up: table. */}
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="border-b border-line bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="w-10 px-3 py-2.5">
                    <input type="checkbox" aria-label={tr("Select all")} checked={allShown} onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((p) => p.id)) : new Set())} />
                  </th>
                  <th className="px-2 py-2.5 font-medium">{tr("Product")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Category")}</th>
                  <th className="px-2 py-2.5 text-right font-medium">{tr("Price ex GST")}</th>
                  <th className="px-2 py-2.5 text-right font-medium">{tr("Carton ex GST")}</th>
                  <th className="px-2 py-2.5 text-right font-medium">{tr("Stock")}</th>
                  <th className="px-2 py-2.5 font-medium">{tr("Receive / adjust")}</th>
                  <th className="w-20" />
                </tr>
              </thead>
              <tbody>
                {paged.visible.map((p) => (
                  <tr key={p.id} className={cx("border-b border-line last:border-0", !p.active && "opacity-55", selected.has(p.id) && "bg-blue-50/50")}>
                    <td className="px-3 py-2.5">
                      <input type="checkbox" aria-label={`Select ${p.name}`} checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex items-center gap-3">
                        <Thumb p={p} />
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900">
                            {p.name} {p.featured && <Badge tone="violet">{tr("Featured")}</Badge>} {!p.active && <Badge>{tr("Hidden")}</Badge>}
                          </p>
                          <p className="text-xs text-slate-500">
                            {[p.sku, p.packSize].filter(Boolean).join(" · ")} {" "}{tr("· per")}{" "}{tr(p.unit)}
                            {p.minQty > 1 && <> {tr(`· min ${p.minQty}`)}</>}
                          </p>
                          <SupplierNote name={p.supplierId && supplierNames.get(p.supplierId)} />
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-slate-600">{tr(p.category)}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      {aud(p.priceCents)}
                      <MarginNote p={p} className="block" />
                      {!p.gst && <span className="block text-[11px] text-slate-400">{tr("GST free")}</span>}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      <CartonCell p={p} />
                    </td>
                    <td className={cx("px-2 py-2.5 text-right font-semibold tabular-nums", stockTone(p.stock))}>
                      {p.stock}
                      {cartonSize(p.packSize, p.unit) && p.stock > 0 && <span className="block text-[11px] font-normal whitespace-nowrap text-slate-500">{formatCartons(p.stock, cartonSize(p.packSize, p.unit))}</span>}
                      {p.waiting.length > 0 && (
                        <span className="mt-0.5 block">
                          <WaitingChip p={p} onClick={() => setShowWaiting(p)} />
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5">
                      <StockAdjust id={p.id} onResult={setToast} />
                    </td>
                    <td className="pr-3">
                      <div className="flex">
                        <Link href={`/admin/product-sales?product=${p.id}`} className={btn("ghost", "icon")} title={tr("Sales of this product")} aria-label={tr("Sales of this product")}>
                          <ChartColumn className="size-3.5" />
                        </Link>
                        <button className={btn("ghost", "icon")} onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                          <Pencil className="size-3.5" />
                        </button>
                        {isAdmin && (
                          <button className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")} aria-label={`Delete ${p.name}`} onClick={() => remove(p)}>
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <LoadMore remaining={paged.remaining} onMore={paged.more} />
          </Card>
        </>
      )}
      <Modal wide stayOpen open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? tr("Add product") : tr("Edit product")}>
        {editing !== null && (
          <ProductForm
            product={editing === "new" ? null : editing}
            categories={categories}
            suppliers={suppliers}
            onDone={(message) => {
              setEditing(null);
              // Most saves speak for themselves; a product switched between packs and cartons says what its stock became.
              if (message?.startsWith("Sold by the ")) setToast({ id: Date.now(), tone: "ok", text: tr(message) });
            }}
          />
        )}
      </Modal>
      <Modal open={showWaiting !== null} onClose={() => setShowWaiting(null)} title={showWaiting ? tr("Waiting for {name}", { name: showWaiting.name }) : ""}>
        {showWaiting && <WaitingList p={showWaiting} />}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

const stockTone = (stock: number) => (stock <= 0 ? "text-red-600" : stock <= LOW_STOCK ? "text-amber-700" : "text-slate-900");

function SupplierNote({ name }: { name: string | null | undefined }) {
  const tr = useT();
  if (!name) return null;
  return (
    <p className="text-xs text-slate-500">
      {tr("Supplier:")} {name}
    </p>
  );
}

function Thumb({ p }: { p: Product }) {
  return (
    <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-slate-100 text-slate-400">
      {/* eslint-disable-next-line @next/next/no-img-element -- our own API */}
      {p.imageUrl ? <img src={p.imageUrl} alt="" loading="lazy" decoding="async" className="size-full object-cover" /> : <ImageIcon className="size-4" />}
    </span>
  );
}

/** Same columns as the import template, so the file can be edited in Excel and imported back. */
function exportCsv(products: Product[]) {
  const yn = (b: boolean) => (b ? "yes" : "no");
  const money = (c: number | null) => (c != null ? (c / 100).toFixed(2) : "");
  const csv = toCsv([
    TEMPLATE_HEADERS,
    ...products.map((p) => [p.sku, p.name, (p.priceCents / 100).toFixed(2), p.costCents != null ? (p.costCents / 100).toFixed(2) : "", p.category, p.packSize, p.unit, p.minQty, p.stock, p.barcode ?? "", p.description, yn(p.gst), yn(p.featured), yn(p.active), money(p.cartonPriceCents), money(p.cartonCostCents)]),
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: `foodpac-products-${new Date().toISOString().slice(0, 10)}.csv` }).click();
  URL.revokeObjectURL(url);
}

function StockAdjust({ id, onResult }: { id: string; onResult: (t: ToastMessage) => void }) {
  const tr = useT();
  const [v, setV] = useState("");
  const [pending, start] = useTransition();
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(v);
        start(async () => {
          const r = await adjustStock(id, n);
          onResult({ id: Date.now(), text: r.ok ? (r.message ?? "Updated") : r.error, tone: r.ok ? "ok" : "warn" });
          if (r.ok) setV("");
        });
      }}
    >
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="+24 / −2" inputMode="numeric" className={cx(inputCls, "h-8 w-24")} />
      <button disabled={pending || !v} className={btn("secondary", "sm")}>
        {tr("Apply")}</button>
    </form>
  );
}

function ProductForm({ product: p, categories, suppliers, onDone }: { product: Product | null; categories: string[]; suppliers: Supplier[]; onDone: (message?: string) => void }) {
  const tr = useT();
  const [state, form] = useKeptForm(saveProduct);
  const [photo, setPhoto] = useState<string | null>(p?.imageUrl ?? null);
  const [removing, setRemoving] = useState(false);
  // The price ex GST (what's saved) and incl. GST, kept in step: type either one.
  const [gstOn, setGstOn] = useState(p?.gst !== false);
  // Pack size and unit as typed, so the stock can be entered in cartons and packs as soon as there's a carton size.
  const [packSize, setPackSize] = useState(p?.packSize ?? "");
  const [unit, setUnit] = useState(p?.unit ?? "carton");
  // A product sold only by the whole carton shows its price and cost as the carton's, where they were typed.
  const soldByCarton = !!p && CARTON_UNIT.test(p.unit);
  const dollars = (c: number | null | undefined) => (c != null ? (c / 100).toFixed(2) : "");
  const [exPrice, setExPrice] = useState(p && !soldByCarton ? dollars(p.priceCents) : "");
  const [incPrice, setIncPrice] = useState(p && !soldByCarton ? withGst(p.priceCents / 100, p.gst !== false) : "");
  const [cartonPriceText, setCartonPriceText] = useState(soldByCarton ? dollars(p!.priceCents) : dollars(p?.cartonPriceCents));
  // Sold by the whole carton after saving: the unit says so, or there's only a carton price.
  const cartonMode = CARTON_UNIT.test(unit.trim()) || (!exPrice.trim() && !!cartonPriceText.trim());
  useEffect(() => {
    if (state?.ok) onDone(state.message);
  }, [state, onDone]);
  return (
    <KeptForm form={form} className="grid gap-4 sm:grid-cols-2">
      {p && <input type="hidden" name="id" value={p.id} />}
      <Field label={tr("Product name")} className="sm:col-span-2">
        <input name="name" required defaultValue={p?.name} className={inputCls} />
      </Field>
      <Field label={tr("SKU")}>
        <input name="sku" required defaultValue={p?.sku} className={cx(inputCls, "uppercase")} />
      </Field>
      <Field label={tr("Barcode (optional)")}>
        <input name="barcode" defaultValue={p?.barcode ?? ""} className={inputCls} />
      </Field>
      <Field label={tr("Category")}>
        <select name="category" defaultValue={p?.category ?? categories[0]} className={inputCls}>
          {(p && !categories.includes(p.category) ? [p.category, ...categories] : categories).map((c) => (
            <option key={c} value={c}>
              {tr(c)}
            </option>
          ))}
        </select>
        <Link href="/admin/categories" className="mt-1 inline-block text-xs text-blue-700 hover:underline">
          {tr("Add or rename categories")}
        </Link>
      </Field>
      <Field label={tr("Supplier (optional)")}>
        <select name="supplierId" defaultValue={p?.supplierId ?? ""} className={inputCls}>
          <option value="">{tr("Not set")}</option>
          {/* Suppliers no longer used aren't offered, except the one this product already has. */}
          {suppliers
            .filter((s) => s.active || s.id === p?.supplierId)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
        <Link href="/admin/suppliers" className="mt-1 inline-block text-xs text-blue-700 hover:underline">
          {tr("Add or edit suppliers")}
        </Link>
      </Field>
      <Field label={tr("Pack size")} hint={tr("e.g. 10 kg / carton, 500 pcs / carton")}>
        <input name="packSize" value={packSize} onChange={(e) => setPackSize(e.target.value)} className={inputCls} />
      </Field>
      <Field label={tr("Sold by (unit)")}>
        <input name="unit" value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls} />
      </Field>
      <Field label={tr("List price per unit, ex GST ($, optional)")} hint={tr("Customers with their own price see that instead. Leave empty and fill in the carton price to sell only by the whole carton.")}>
        <input
          name="price"
          inputMode="decimal"
          value={exPrice}
          onChange={(e) => {
            setExPrice(e.target.value);
            setIncPrice(withGst(Number(e.target.value), gstOn));
          }}
          className={inputCls}
        />
      </Field>
      <Field label={tr("GST")} hint={tr("10% for most goods. 0% for GST-free goods, such as basic food.")}>
        <select
          name="gst"
          value={gstOn ? "on" : "off"}
          onChange={(e) => {
            const on = e.target.value === "on";
            setGstOn(on);
            setIncPrice(withGst(Number(exPrice), on));
          }}
          className={inputCls}
        >
          <option value="on">10%</option>
          <option value="off">{tr("0% (GST free)")}</option>
        </select>
      </Field>
      <Field label={tr("Price incl. GST ($)")} hint={gstOn ? tr("The price ex GST plus 10%. Type a price incl. GST here and the price ex GST is worked out.") : tr("GST free: the same as the price ex GST.")}>
        <input
          inputMode="decimal"
          value={incPrice}
          readOnly={!gstOn}
          onChange={(e) => {
            setIncPrice(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value.trim() && Number.isFinite(n)) setExPrice((n / (1 + GST_RATE)).toFixed(2));
          }}
          className={cx(inputCls, !gstOn && "bg-slate-50 text-slate-500")}
        />
      </Field>
      <Field
        label={tr("Cost per unit, ex GST ($, optional)")}
        hint={
          p?.cost?.source === "received"
            ? tr("Margins use the average cost of goods received: {cost}.", { cost: aud(Math.round(p.cost.cents)) })
            : tr("What a unit costs you, for margins and below-cost warnings. Goods received replace it with their average cost.")
        }
      >
        <input name="cost" inputMode="decimal" defaultValue={soldByCarton ? "" : dollars(p?.costCents)} className={inputCls} />
      </Field>
      <Field
        label={tr("Carton price, ex GST ($, optional)")}
        hint={
          exPrice.trim()
            ? tr("For products sold by the pack with a carton size. Empty: a pack's price × the packs in a carton. Customers ordering a whole carton pay this, or their own pack price × the packs if that's lower.")
            : tr("No unit price: the product is sold only by the whole carton, at this price. Stock counted in packs becomes whole cartons when you save.")
        }
      >
        <input
          name="cartonPrice"
          inputMode="decimal"
          value={cartonPriceText}
          onChange={(e) => setCartonPriceText(e.target.value)}
          placeholder={p && cartonOf(p) ? (cartonOf({ ...p, cartonPriceCents: null })!.price / 100).toFixed(2) : undefined}
          className={inputCls}
        />
      </Field>
      <Field label={tr("Carton cost, ex GST ($, optional)")} hint={tr("What a whole carton costs you. Empty: a pack's cost × the packs in a carton.")}>
        <input name="cartonCost" inputMode="decimal" defaultValue={soldByCarton ? dollars(p!.costCents) : dollars(p?.cartonCostCents)} placeholder={p && cartonOf({ ...p, cartonCostCents: null })?.cost != null ? (cartonOf({ ...p, cartonCostCents: null })!.cost! / 100).toFixed(2) : undefined} className={inputCls} />
      </Field>
      <Field label={tr("Minimum order (units)")}>
        <input name="minQty" type="number" min={1} defaultValue={p?.minQty ?? 1} className={inputCls} />
      </Field>
      <StockInput stock={p?.stock ?? 0} wasCarton={soldByCarton} cartons={cartonMode} per={perCarton(packSize)} unit={unit} />
      <Field label={tr("Description")} className="sm:col-span-2">
        <textarea name="description" rows={3} defaultValue={p?.description} className={cx(inputCls, "h-auto py-2")} />
      </Field>
      <div className="flex items-center gap-4 sm:col-span-2">
        <span className="grid size-24 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-slate-50 text-slate-300">
          {photo && !removing ? (
            // eslint-disable-next-line @next/next/no-img-element -- local preview or our own API
            <img src={photo} alt="" className="size-full object-contain" />
          ) : (
            <ImageIcon className="size-6" />
          )}
        </span>
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-600">{tr("Photo")}</p>
          <ImageInput name="image" maxSide={1600} trimDarkBars label={p?.hasImage ? "Replace photo" : "Choose photo"} onPreview={(u) => setPhoto(u ?? p?.imageUrl ?? null)} />
          <p className="text-[11px] text-slate-400">{tr("Square photos on a white background look best in the shop. Large photos are shrunk automatically.")}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm sm:col-span-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="featured" defaultChecked={p?.featured ?? false} /> {" "}{tr("Featured on homepage")}</label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="active" defaultChecked={p?.active ?? true} /> {" "}{tr("Show in shop")}</label>
        {p?.hasImage && (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="removeImage" onChange={(e) => setRemoving(e.target.checked)} /> {" "}{tr("Remove photo")}</label>
        )}
      </div>
      <div className="sm:col-span-2">
        <FormError message={state && !state.ok ? state.error : null} />
      </div>
      <SubmitButton className="sm:col-span-2">{p ? tr("Save product") : tr("Add product")}</SubmitButton>
    </KeptForm>
  );
}

/** "12 waiting · 3 customers": tap to see who. */
function WaitingChip({ p, onClick }: { p: Product; onClick: () => void }) {
  const tr = useT();
  const customers = new Set(p.waiting.map((w) => w.customer)).size;
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-red-700 ring-1 ring-red-200 hover:bg-red-100">
      <Clock className="size-3" />
      {tr(customers === 1 ? "{n} waiting · 1 customer" : "{n} waiting · {c} customers", { n: waitingQty(p), c: customers })}
    </button>
  );
}

/** Who ordered a product that's out of stock, oldest first: the order stock goes to when it arrives. */
function WaitingList({ p }: { p: Product }) {
  const tr = useT();
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">{tr("Stock you receive with + goes to these orders first, oldest first. What's left goes back on sale in the shop.")}</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {p.waiting.map((w) => (
          <li key={w.orderId} className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{w.customer}</p>
              <p className="text-xs text-slate-500">
                <Link href={`/admin/sales/${w.orderId}`} className="font-medium text-blue-700 hover:underline">
                  {w.number}
                </Link>{" "}
                · {tr("delivery {date}", { date: tr(prettyDate(w.deliveryDate, { weekday: "short", day: "numeric", month: "short" })) })}
              </p>
            </div>
            {w.phone && (
              <a href={`tel:${w.phone.replace(/\s/g, "")}`} className={btn("ghost", "sm")} title={w.phone}>
                <Phone className="size-3.5" /> <span className="max-sm:sr-only">{w.phone}</span>
              </a>
            )}
            <span className="shrink-0 text-sm font-semibold text-red-700 tabular-nums">
              {w.qty} {tr(p.unit)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A whole carton's price and cost: its own when set, else a pack's × the packs. Null for products not sold by the pack. */
function cartonOf(p: Pick<Product, "packSize" | "unit" | "priceCents" | "cartonPriceCents" | "cartonCostCents" | "cost">) {
  const per = cartonSize(p.packSize, p.unit);
  if (!per) return null;
  return { per, price: cartonPrice(p.priceCents, per, p.cartonPriceCents)!, cost: cartonCost(p.cost?.cents, per, p.cartonCostCents), own: p.cartonPriceCents != null };
}

/**
 * What a whole carton sells for and costs, for the list: a product sold by the pack (its carton
 * price, or the packs'), or one sold by the carton (its own price is the carton's).
 */
function cartonColumn(p: Product) {
  if (CARTON_UNIT.test(p.unit.trim())) return { per: perCarton(p.packSize), price: p.priceCents, cost: p.cost ? Math.round(p.cost.cents) : null, own: true };
  return cartonOf(p);
}

/** The carton column: its price, then its cost and margin. */
function CartonCell({ p }: { p: Product }) {
  const tr = useT();
  const c = cartonColumn(p);
  // Sold by the pack, but nobody has said how many are in a carton.
  if (!c) return <span className="text-[11px] text-slate-400">{tr("No pack size")}</span>;
  return (
    <>
      <span className={cx(!c.own && "text-slate-500")} title={c.own ? undefined : tr("A pack's price × {n}", { n: c.per ?? 0 })}>
        {aud(c.price)}
      </span>
      <span className="block text-[11px] whitespace-nowrap text-slate-500">
        {c.cost !== null ? tr("cost {cost}", { cost: aud(c.cost) }) : tr("no cost")}
        {c.per && <> · {tr("{n} per ctn", { n: c.per })}</>}
      </span>
      {c.cost !== null && <MarginNote p={{ priceCents: c.price, cost: { cents: c.cost, source: "manual" } }} className="block" />}
    </>
  );
}

/** On a phone card: "Carton $98.00 · cost $74.00". */
function CartonNote({ p, className }: { p: Product; className?: string }) {
  const tr = useT();
  const c = cartonColumn(p);
  if (!c) return null;
  return (
    <p className={cx("text-slate-500 tabular-nums", className)}>
      {c.per ? tr("Carton of {n}", { n: c.per }) : tr("Carton")} <span className="font-semibold text-slate-700">{aud(c.price)}</span>
      {c.cost !== null && <> · {tr("cost {cost}", { cost: aud(c.cost) })}</>}
    </p>
  );
}

/**
 * Stock on hand, in the unit the product is sold by once saved: cartons and loose packs
 * ("17 ctn + 2 pk") for a product sold by the pack with a carton size, whole cartons for one sold by
 * the carton, else one number. Switching between packs and cartons converts what's there (loose
 * packs that don't make a carton are pointed out). The hidden field is what's saved.
 */
function StockInput({ stock, wasCarton, cartons, per, unit }: { stock: number; wasCarton: boolean; cartons: boolean; per: number | null; unit: string }) {
  const tr = useT();
  const whole = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  const split = (n: number, inCartons: boolean, size: number | null) =>
    size && !inCartons ? { ctn: String(Math.floor(n / size)), pk: String(n % size), one: "" } : { ctn: inCartons ? String(n) : "", pk: "0", one: String(n) };
  const [boxes, setBoxes] = useState(() => split(stock, wasCarton, per));
  const [loose, setLoose] = useState(0);
  // The total as entered, in the mode it was entered in.
  const totalIn = (b: typeof boxes, inCartons: boolean, size: number | null) => (inCartons ? whole(b.ctn || b.one) : size ? whole(b.ctn) * size + whole(b.pk) : whole(b.one));
  const [mode, setMode] = useState({ cartons: wasCarton, per });
  if (mode.cartons !== cartons || mode.per !== per) {
    const before = totalIn(boxes, mode.cartons, mode.per);
    let next = before;
    let left = 0;
    if (per && !mode.cartons && cartons) {
      next = Math.floor(before / per);
      left = before % per;
    } else if (per && mode.cartons && !cartons) next = before * per;
    setMode({ cartons, per });
    setLoose(left);
    setBoxes(split(next, cartons, per));
  }
  const total = totalIn(boxes, cartons, per);
  const set = (patch: Partial<typeof boxes>) => {
    setLoose(0);
    setBoxes((b) => ({ ...b, ...patch }));
  };
  const hint = tr("Available to sell. Orders reserve from this.");
  return (
    <Field
      label={tr("Stock on hand")}
      hint={
        <>
          {cartons ? tr("{n} cartons in all", { n: total }) : per ? tr("{n} {unit} in all", { n: total, unit: tr(unit) }) : null}
          {loose > 0 && <span className="text-amber-700"> · {tr("{n} loose packs don't make a carton and won't be counted", { n: loose })}</span>}
          {(cartons || per) && " · "}
          {hint}
        </>
      }
    >
      <input type="hidden" name="stock" value={total} />
      {/* What it was when the form opened: left as it was, the save doesn't touch stock (orders since then keep what they took). */}
      <input type="hidden" name="stockWas" value={stock} />
      {cartons ? (
        <span className="flex items-center gap-2">
          <input type="number" min={0} value={boxes.ctn} onChange={(e) => set({ ctn: e.target.value })} aria-label={tr("Cartons")} className={cx(inputCls, "min-w-0 flex-1")} />
          <span className="shrink-0 text-sm text-slate-500">{tr("ctn")}</span>
        </span>
      ) : per ? (
        <span className="flex items-center gap-2">
          <input type="number" min={0} value={boxes.ctn} onChange={(e) => set({ ctn: e.target.value })} aria-label={tr("Cartons")} className={cx(inputCls, "min-w-0 flex-1")} />
          <span className="shrink-0 text-sm text-slate-500">{tr("ctn")} +</span>
          <input type="number" min={0} value={boxes.pk} onChange={(e) => set({ pk: e.target.value })} aria-label={tr("Packs")} className={cx(inputCls, "min-w-0 flex-1")} />
          <span className="shrink-0 text-sm text-slate-500">{tr("pk")}</span>
        </span>
      ) : (
        <span className="flex items-center gap-2">
          <input type="number" min={0} value={boxes.one} onChange={(e) => set({ one: e.target.value })} aria-label={tr("Stock on hand")} className={cx(inputCls, "min-w-0 flex-1")} />
          <span className="shrink-0 text-sm text-slate-500">{tr(unit)}</span>
        </span>
      )}
    </Field>
  );
}

const CARTON_UNIT = /^(carton|ctn)s?$/i;

/** "Margin 23%" under the price; red when it sells below cost, amber when thin. Nothing without a cost. */
function MarginNote({ p, className }: { p: Pick<Product, "priceCents" | "cost">; className?: string }) {
  const tr = useT();
  if (!p.cost || p.priceCents <= 0) return null;
  const pct = Math.round(((p.priceCents - p.cost.cents) / p.priceCents) * 100);
  return (
    <span
      className={cx("text-[11px] tabular-nums", pct < 0 ? "font-semibold text-red-600" : pct < 10 ? "text-amber-700" : "text-slate-400", className)}
      title={tr("Cost {cost} ex GST", { cost: aud(Math.round(p.cost.cents)) })}
    >
      {pct < 0 ? tr("Below cost") : tr("Margin {pct}%", { pct })}
    </span>
  );
}

/** "15.65" ex GST → "17.22" incl. GST (blank when the price isn't a number yet). */
function withGst(ex: number, gst: boolean) {
  if (!Number.isFinite(ex) || ex <= 0) return "";
  return (Math.round(ex * 100 * (gst ? 1 + GST_RATE : 1)) / 100).toFixed(2);
}
