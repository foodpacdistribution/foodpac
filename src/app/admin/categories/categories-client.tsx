"use client";

import { ArrowDown, ArrowUp, Boxes, ExternalLink, Eye, EyeOff, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import Link from "@/components/link";
import { useActionState, useEffect, useState, useTransition } from "react";
import { moveCategoryBy, removeCategory, saveCategoryForm, setCategoryInMenu } from "@/app/actions/categories";
import { categoryHref } from "@/app/(site)/content";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { Badge, btn, Card, cx, EmptyState, Field, inputCls, PageHeader, Spinner } from "@/components/ui";
import { useT } from "@/components/i18n";
import type { ActionResult } from "@/lib/action";
import type { ShopCategory } from "@/lib/category-store";

export function CategoriesClient({ categories, isAdmin }: { categories: ShopCategory[]; isAdmin: boolean }) {
  const tr = useT();
  const [editing, setEditing] = useState<ShopCategory | "new" | null>(null);
  const [deleting, setDeleting] = useState<ShopCategory | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [busy, start] = useTransition();
  const run = (fn: () => Promise<ActionResult<unknown>>) =>
    start(async () => {
      const r = await fn();
      if (!r.ok || r.message) setToast({ id: Date.now(), text: r.ok ? r.message! : r.error, tone: r.ok ? "ok" : "warn" });
    });
  const listed = categories.filter((c) => c.id);
  const loose = categories.filter((c) => !c.id);

  return (
    <>
      <PageHeader
        title={tr("Categories")}
        subtitle={tr("The website's menu shows these in this order (those with products on sale). Rename one and its products move with it.")}
        actions={
          <>
            <Link href="/admin/products" className={btn("secondary")}>
              <Boxes className="size-4" /> {tr("Products & Stock")}
            </Link>
            <button type="button" onClick={() => setEditing("new")} className={btn("primary")}>
              <Plus className="size-4" /> {tr("Add category")}
            </button>
          </>
        }
      />

      {categories.length === 0 ? (
        <Card>
          <EmptyState icon={Tags} title={tr("No categories yet")}>
            <div className="mt-4">
              <button type="button" onClick={() => setEditing("new")} className={btn("primary")}>
                <Plus className="size-4" /> {tr("Add category")}
              </button>
            </div>
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-2">
          {listed.map((c, i) => (
            <Card key={c.id} className={cx("flex flex-col gap-3 p-3 sm:flex-row sm:items-center", !c.showInMenu && "opacity-70")}>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                  <span className="tabular-nums text-slate-400">{String(i + 1).padStart(2, "0")}</span>
                  <button type="button" onClick={() => setEditing(c)} className="text-left hover:underline">
                    {c.name}
                  </button>
                  {c.nameZh && <span className="font-normal text-slate-500">{c.nameZh}</span>}
                  {!c.showInMenu && <Badge tone="amber">{tr("Not in the menu")}</Badge>}
                  {c.showInMenu && c.n === 0 && <Badge>{tr("Nothing on sale")}</Badge>}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  <Link href={`/admin/products?category=${encodeURIComponent(c.name)}`} className="text-blue-700 hover:underline">
                    {tr("{n} products", { n: c.total })}
                  </Link>
                  {c.total !== c.n && <> · {tr("{n} on sale", { n: c.n })}</>}
                  {c.description && <> · <span className="line-clamp-1 inline">{c.description}</span></>}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" disabled={busy || i === 0} onClick={() => run(() => moveCategoryBy(c.id!, -1))} className={btn("ghost", "icon")} aria-label={tr("Move up")} title={tr("Move up")}>
                  <ArrowUp className="size-4" />
                </button>
                <button type="button" disabled={busy || i === listed.length - 1} onClick={() => run(() => moveCategoryBy(c.id!, 1))} className={btn("ghost", "icon")} aria-label={tr("Move down")} title={tr("Move down")}>
                  <ArrowDown className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(() => setCategoryInMenu(c.id!, !c.showInMenu))}
                  className={btn("ghost", "icon")}
                  aria-label={tr(c.showInMenu ? "Hide from the menu" : "Show in the menu")}
                  title={tr(c.showInMenu ? "Hide from the menu" : "Show in the menu")}
                >
                  {c.showInMenu ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
                <a href={categoryHref(c.name)} target="_blank" rel="noreferrer" className={btn("ghost", "icon")} aria-label={tr("View on the website")} title={tr("View on the website")}>
                  <ExternalLink className="size-4" />
                </a>
                <button type="button" onClick={() => setEditing(c)} className={btn("ghost", "icon")} aria-label={tr("Edit")} title={tr("Edit")}>
                  <Pencil className="size-4" />
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => (c.total > 0 ? setDeleting(c) : confirm(tr("Delete the category “{name}”?", { name: c.name })) && run(() => removeCategory(c.id!, null)))}
                    className={btn("ghost", "icon", "text-red-600 hover:bg-red-50")}
                    aria-label={tr("Delete")}
                    title={tr("Delete")}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
            </Card>
          ))}

          {loose.length > 0 && (
            <Card className="p-3">
              <p className="text-sm font-semibold text-slate-900">{tr("Used by products but not in the list")}</p>
              <p className="mb-2 text-xs text-slate-500">{tr("Add one to give it a Chinese name, a description and a place in the menu.")}</p>
              <ul className="divide-y divide-line">
                {loose.map((c) => (
                  <li key={c.name} className="flex items-center gap-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      {c.name} <span className="text-xs text-slate-500">· {tr("{n} products", { n: c.total })}</span>
                    </span>
                    <button type="button" onClick={() => setEditing(c)} className={btn("secondary", "sm")}>
                      <Plus className="size-3.5" /> {tr("Add to the list")}
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" || (editing && !editing.id) ? tr("Add category") : tr("Edit category")} wide>
        {editing !== null && <CategoryForm key={editing === "new" ? "new" : (editing.id ?? editing.name)} category={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal open={deleting !== null} onClose={() => setDeleting(null)} title={tr("Delete category")}>
        {deleting && (
          <DeleteForm
            category={deleting}
            others={listed.filter((c) => c.id !== deleting.id)}
            busy={busy}
            onDelete={(moveTo) =>
              run(async () => {
                const r = await removeCategory(deleting.id!, moveTo);
                if (r.ok) setDeleting(null);
                return r;
              })
            }
          />
        )}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

function CategoryForm({ category: c, onDone }: { category: ShopCategory | null; onDone: () => void }) {
  const tr = useT();
  const [state, action, saving] = useActionState(saveCategoryForm, undefined);
  const [name, setName] = useState(c?.name ?? "");
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);
  const renaming = !!c?.id && name.trim() !== c.name && name.trim() !== "";

  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      {c?.id && <input type="hidden" name="id" value={c.id} />}
      <Field label={tr("Name (English)")} hint={tr("Shown on the English site and used for its web address.")}>
        <input name="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("e.g. Bubble tea supplies")} className={inputCls} />
      </Field>
      <Field label={tr("Name (Chinese)")} hint={tr("Shown on the 中文 site. Leave empty to use the English name.")}>
        <input name="nameZh" maxLength={80} defaultValue={c?.nameZh} placeholder={tr("e.g. 奶茶用品")} className={inputCls} />
      </Field>
      <Field label={tr("Description (English)")} hint={tr("One sentence under the heading on its page, and on the About page.")}>
        <textarea name="description" rows={3} maxLength={400} defaultValue={c?.description} className={cx(inputCls, "h-auto py-2")} />
      </Field>
      <Field label={tr("Description (Chinese)")}>
        <textarea name="descriptionZh" rows={3} maxLength={400} defaultValue={c?.descriptionZh} className={cx(inputCls, "h-auto py-2")} />
      </Field>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="showInMenu" defaultChecked={c?.showInMenu ?? true} /> {tr("Show in the website's menu (once it has products on sale)")}
      </label>
      {renaming && c.total > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200 sm:col-span-2">
          {tr("Its {n} products move to the new name, and its web address changes to {href}.", { n: c.total, href: categoryHref(name.trim()) })}
        </p>
      )}
      <div className="sm:col-span-2">
        <FormError message={state && !state.ok ? state.error : null} />
      </div>
      <button type="submit" disabled={saving} className={btn("primary", "md", "sm:col-span-2")}>
        {saving ? <Spinner className="size-3.5" /> : null} {c?.id ? tr("Save category") : tr("Add category")}
      </button>
    </form>
  );
}

function DeleteForm({ category: c, others, busy, onDelete }: { category: ShopCategory; others: ShopCategory[]; busy: boolean; onDelete: (moveTo: string) => void }) {
  const tr = useT();
  const [moveTo, setMoveTo] = useState(others[0]?.id ?? "");
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-700">{tr("“{name}” has {n} products. Choose a category to move them to; then it's deleted.", { name: c.name, n: c.total })}</p>
      <Field label={tr("Move its products to")}>
        <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className={inputCls}>
          {others.map((o) => (
            <option key={o.id} value={o.id!}>
              {tr(o.name)}
            </option>
          ))}
        </select>
      </Field>
      <button type="button" disabled={busy || !moveTo} onClick={() => onDelete(moveTo)} className={btn("danger", "md", "w-full")}>
        {busy ? <Spinner className="size-3.5" /> : <Trash2 className="size-4" />} {tr("Move products and delete")}
      </button>
    </div>
  );
}
