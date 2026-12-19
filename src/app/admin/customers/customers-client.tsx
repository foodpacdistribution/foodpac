"use client";

import { Building2, FileText, KeyRound, Mail, MapPin, Package, Pencil, Phone, Plus, Search, Store, Tags, Upload } from "lucide-react";
import Link from "@/components/link";
import { WEEKDAYS } from "@/lib/dates";
import { useDeferredValue, useEffect, useMemo, useState, useTransition } from "react";
import { checkCustomerCode, checkCustomerName, deleteCustomer, removeCustomerLogin, saveCustomer } from "@/app/actions/customers";
import { setSalesStage } from "@/app/actions/pipeline";
import { FormError, Modal, SubmitButton, KeptForm, Toast, type ToastMessage, useKeptForm } from "@/components/client-ui";
import { Badge, btn, Card, cx, EmptyState, Field, inputCls, PageHeader, Spinner } from "@/components/ui";
import type { ShopLogin } from "@/lib/customer-account";
import type { PaymentTerms, SalesStage } from "@/lib/db/schema";
import { SALES_STAGES, STAGE_INFO } from "@/lib/sales-stage";
import { aud, PAYMENT_TERMS_LABEL } from "@/lib/money";
import { useT } from "@/components/i18n";
import { OpenAsCustomer } from "@/components/acting-strip";
import { AddressInput } from "@/components/address-input";
import { OpenAccountForm } from "../pipeline/open-account-form";
import { SameContact, SameOwner, useEmailUse } from "./same-owner";
import { BulkLoginsForm } from "./bulk-logins";

export type Customer = {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  abn: string | null;
  active: boolean;
  approved: boolean;
  paymentTerms: PaymentTerms;
  /** Must pay before their order goes ahead (no invoice terms; bank transfers wait for the money). */
  mustPayFirst?: boolean;
  creditLimitCents: number | null;
  /** Fixed delivery days (ISO weekdays); empty = the shop's next delivery day. */
  deliveryDays: number[];
  salesStage: SalesStage;
  /** `startingPassword`: hasn't chosen their own yet, so their code doesn't sign them in. */
  login: ShopLogin | null;
  orderCount: number;
  spend90Cents: number;
  unpaidCents: number;
  lastOrderAt: string | null;
  /** Past its due date (the list only; the customer's page works it out itself). */
  overdueCents?: number;
  /** The office has locked the account. */
  held?: boolean;
  /** Over their credit limit, or something is overdue. */
  owes?: boolean;
};

/** Customers drawn at a time. */
const PAGE = 60;

const FILTERS = [
  ["all", "All"],
  ["approval", "Needs approval"],
  ["portal", "Portal on"],
  ["unpaid", "Unpaid"],
  ["owing", "Owes too much"],
  ["locked", "Locked"],
  ["inactive", "Inactive"],
] as const;

export function CustomersClient({
  customers,
  isAdmin,
  sales,
  startFilter,
}: {
  customers: Customer[];
  /** The filter to open with, from the page address. */
  startFilter?: string;
  isAdmin: boolean;
  /** Sales staff: open accounts and edit customers, terms and credit included; not the account code, switching customers off or importing. */
  sales?: boolean;
}) {
  const tr = useT();
  const [editing, setEditing] = useState<Customer | "new" | null>(null);
  const [opening, setOpening] = useState(false);
  const [bulkLogins, setBulkLogins] = useState(false);
  // Sales staff: the customer whose stage they're changing.
  const [staging, setStaging] = useState<Customer | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>(() => FILTERS.find(([f]) => f === startFilter)?.[0] ?? "all");
  const deferredQ = useDeferredValue(q);
  // Hundreds of customers: draw them a page at a time, starting again when the search changes.
  const [limit, setLimit] = useState(PAGE);
  const listKey = `${deferredQ}|${filter}`;
  const [prevKey, setPrevKey] = useState(listKey);
  if (prevKey !== listKey) {
    setPrevKey(listKey);
    setLimit(PAGE);
  }
  const shown = useMemo(() => {
    const s = deferredQ.trim().toLowerCase();
    return customers.filter(
      (c) =>
        (filter === "all" ||
          (filter === "approval" && !c.approved && c.active) ||
          (filter === "portal" && !!c.login) ||
          (filter === "unpaid" && c.unpaidCents > 0) ||
          (filter === "owing" && !!c.owes && !c.held && c.active) ||
          (filter === "locked" && !!c.held) ||
          (filter === "inactive" && !c.active)) &&
        (!s || [c.code, c.name, c.phone, c.email, c.address, c.abn, c.login?.email].some((v) => v?.toLowerCase().includes(s))),
    );
  }, [customers, deferredQ, filter]);
  const counts = {
    all: customers.length,
    approval: customers.filter((c) => !c.approved && c.active).length,
    portal: customers.filter((c) => c.login).length,
    unpaid: customers.filter((c) => c.unpaidCents > 0).length,
    owing: customers.filter((c) => c.owes && !c.held && c.active).length,
    locked: customers.filter((c) => c.held).length,
    inactive: customers.filter((c) => !c.active).length,
  };

  return (
    <>
      <PageHeader
        title={tr("Customers")}
        subtitle={tr("Give a customer a portal login and they can follow their own orders, see the delivery photo and signature.")}
        actions={
          sales ? (
            <button className={btn("primary")} onClick={() => setOpening(true)}>
              <Store className="size-4" /> {tr("Open account")}
            </button>
          ) : <>
            <button className={btn("secondary")} onClick={() => setBulkLogins(true)}>
              <KeyRound className="size-4" /> {tr("Create portal logins")}
            </button>
            <Link href="/admin/customers/import" className={btn("secondary")}>
              <Upload className="size-4" /> {tr("Import")}
            </Link>
            <button className={btn("primary")} onClick={() => setEditing("new")}>
              <Plus className="size-4" /> {tr("Add customer")}
            </button>
          </>
        }
      />
      {customers.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Search code, name, phone, email, address")} className={cx(inputCls, "pl-9")} />
          </div>
          <div className="-mx-4 flex w-[calc(100%+2rem)] gap-1 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0">
            {FILTERS.map(([f, label]) =>
              f === "all" || counts[f] > 0 ? (
                <button key={f} onClick={() => setFilter(f)} className={btn(filter === f ? "primary" : "ghost", "sm", "shrink-0")}>
                  {tr(label)} <span className="opacity-60">{counts[f]}</span>
                </button>
              ) : null,
            )}
          </div>
        </div>
      )}
      {customers.length === 0 ? (
        <Card>
          <EmptyState icon={Building2} title={tr("No customers yet")}>
            {tr("Add the businesses you deliver to. Orders whose customer name or phone matches are linked automatically.")}</EmptyState>
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState icon={Search} title={tr("No customers match")}>{tr("Try another search or filter.")}</EmptyState>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
            {shown.slice(0, limit).map((c, i) => (
              // Cards off screen aren't laid out or painted until scrolled to (keeps the page quick on phones).
              <div key={c.id} className="stagger flex min-w-0" style={{ "--i": Math.min(i, 8), contentVisibility: "auto", containIntrinsicSize: "auto 260px" } as React.CSSProperties}>
              <Card className={cx("group relative flex w-full min-w-0 flex-col p-3.5 transition-[box-shadow,border-color] duration-150 hover:border-slate-300 hover:shadow-pop sm:p-4", !c.active && "opacity-60")}>
                {/* The whole card opens the customer's page; the phone / email / map links and buttons sit above it. */}
                <Link href={`/admin/customers/${c.id}`} className="absolute inset-0 z-0 rounded-xl" aria-label={tr("View {name}", { name: c.name })} />
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 font-semibold leading-snug break-words text-slate-900 group-hover:text-blue-700">{c.name}</p>
                    <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-slate-500">
                      <span className="truncate font-mono">{c.code}</span>
                      <span className="shrink-0 text-slate-300">·</span>
                      <span className="flex shrink-0 items-center gap-1">
                        <Package className="size-3" /> {tr(c.orderCount === 1 ? "{n} linked order" : "{n} linked orders", { n: c.orderCount })}
                      </span>
                    </p>
                  </div>
                  {/* Above the card-wide stage button sales staff have. */}
                  <button className={btn("ghost", "icon", "relative z-10 -mt-1 -mr-1 size-9 shrink-0")} onClick={() => setEditing(c)} aria-label={`${tr("Edit")} ${c.name}`}>
                    <Pencil className="size-4" />
                  </button>
                </div>
                {(sales || c.salesStage !== "won" || !c.approved || !c.active || c.login || c.held || c.owes) && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {(sales || c.salesStage !== "won") && <Badge tone={STAGE_INFO[c.salesStage].tone}>{tr(STAGE_INFO[c.salesStage].label)}</Badge>}
                    {!c.approved && <Badge tone="amber">{tr("Needs approval")}</Badge>}
                    {!c.active && <Badge>{tr("Inactive")}</Badge>}
                    {c.held && <Badge tone="red">{tr("Account locked")}</Badge>}
                    {c.creditLimitCents !== null && c.unpaidCents > c.creditLimitCents && <Badge tone="amber">{tr("{amount} over the credit limit", { amount: aud(c.unpaidCents - c.creditLimitCents) })}</Badge>}
                    {!!c.overdueCents && <Badge tone="amber">{tr("{amount} overdue", { amount: aud(c.overdueCents) })}</Badge>}
                    {c.login && <Badge tone="green">{tr("Portal on")}</Badge>}
                  </div>
                )}
                <ul className="relative z-10 mt-2.5 space-y-0.5 text-[13px] text-slate-600">
                  {c.phone && (
                    <li>
                      <a href={`tel:${c.phone.replace(/\s+/g, "")}`} className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-50 active:bg-slate-100">
                        <Phone className="size-3.5 shrink-0 text-slate-400" /> <span className="truncate">{c.phone}</span>
                      </a>
                    </li>
                  )}
                  {c.email && (
                    <li>
                      <a href={`mailto:${c.email}`} className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-50 active:bg-slate-100">
                        <Mail className="size-3.5 shrink-0 text-slate-400" /> <span className="truncate">{c.email}</span>
                      </a>
                    </li>
                  )}
                  {c.address && (
                    <li>
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-50 active:bg-slate-100"
                      >
                        <MapPin className="size-3.5 shrink-0 text-slate-400" /> <span className="truncate">{c.address}</span>
                      </a>
                    </li>
                  )}
                  {c.login && (
                    <li className="flex min-w-0 items-center gap-2 py-1">
                      <KeyRound className="size-3.5 shrink-0 text-slate-400" /> <span className="truncate">{tr("Login:")}{" "}{c.login.email}</span>
                    </li>
                  )}
                </ul>
                <dl className="mt-2.5 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] sm:text-xs">
                  <div className="min-w-0">
                    <dt className="truncate text-slate-500">{tr("90-day sales")}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">{aud(c.spend90Cents)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="truncate text-slate-500">{tr("Unpaid")}</dt>
                    <dd className={cx("font-semibold tabular-nums", c.unpaidCents > 0 ? "text-amber-700" : "text-slate-900")}>{aud(c.unpaidCents)}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="truncate text-slate-500">{tr("Last order")}</dt>
                    <dd className="font-semibold text-slate-900">{c.lastOrderAt ? tr(new Date(c.lastOrderAt).toLocaleDateString("en-AU", { day: "numeric", month: "short" })) : "—"}</dd>
                  </div>
                </dl>
                <p className="mt-2 truncate text-[11px] text-slate-500">
                  {tr(PAYMENT_TERMS_LABEL[c.paymentTerms])}
                  {c.creditLimitCents !== null && <> · {tr("limit {amount}", { amount: aud(c.creditLimitCents) })}</>}
                </p>
                {sales && (
                  <button type="button" onClick={() => setStaging(c)} className={btn("secondary", "sm", "relative z-10 mt-3 h-9 w-full")}>
                    <span className={cx("size-2 rounded-full", STAGE_INFO[c.salesStage].dot)} /> {tr("Change status")}
                  </button>
                )}
                {!sales && (
                  <div className="relative z-10 mt-auto grid grid-cols-2 gap-2 pt-3">
                    <Link href={`/admin/customers/${c.id}/prices`} className={btn("secondary", "sm", "h-9")}>
                      <Tags className="size-3.5" /> {tr("Price list")}
                    </Link>
                    <Link href={`/admin/quotes/new?customer=${c.id}`} className={btn("secondary", "sm", "h-9")}>
                      <FileText className="size-3.5" /> {tr("New quote")}
                    </Link>
                    {c.active && c.approved && <OpenAsCustomer customerId={c.id} size="sm" className="col-span-2" />}
                  </div>
                )}
              </Card>
              </div>
            ))}
          </div>
          {shown.length > limit && (
            <div className="mt-4 flex flex-col items-center gap-1.5">
              <button className={btn("secondary", "md", "w-full sm:w-auto")} onClick={() => setLimit((n) => n + PAGE)}>
                {tr("Show more")} <span className="opacity-60">({shown.length - limit})</span>
              </button>
              <p className="text-xs text-slate-400">{tr("Showing {n} of {total}", { n: limit, total: shown.length })}</p>
            </div>
          )}
        </>
      )}
      <Modal open={staging !== null} onClose={() => setStaging(null)} title={staging ? staging.name : tr("Change status")}>
        {staging && (
          <StagePicker
            current={staging.salesStage}
            onPick={async (stage) => {
              const r = await setSalesStage(staging.id, stage);
              setStaging(null);
              setToast({ id: Date.now(), tone: r.ok ? "ok" : "warn", text: r.ok ? `${staging.name}: ${tr(STAGE_INFO[stage].label)}` : r.error });
            }}
          />
        )}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
      <Modal open={bulkLogins} onClose={() => setBulkLogins(false)} title={tr("Create portal logins")}>
        {bulkLogins && (
          <BulkLoginsForm
            onClose={(message) => {
              setBulkLogins(false);
              if (message) setToast({ id: Date.now(), tone: "ok", text: message });
            }}
          />
        )}
      </Modal>
      <Modal open={opening} onClose={() => setOpening(false)} title={tr("Open an account")}>
        {opening && (
          <OpenAccountForm
            start={null}
            onClose={(message) => {
              setOpening(false);
              if (message) setToast({ id: Date.now(), tone: "ok", text: message });
            }}
          />
        )}
      </Modal>
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? tr("Add customer") : tr("Edit customer")}>
        {editing !== null && (
          <CustomerForm
            isAdmin={isAdmin}
            sales={!!sales}
            customer={editing === "new" ? null : editing}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>
    </>
  );
}

const TAKEN = "border-red-600 focus:border-red-600 focus:ring-red-500/20";

/** A warning while typing when another customer already has this code (once typing pauses). Saving checks again. */
function useCodeTaken(typed: string, customer: Customer | null) {
  const tr = useT();
  const [owner, setOwner] = useState<{ typed: string; code: string; name: string } | null>(null);
  const code = typed.trim();
  const id = customer?.id ?? null;
  const own = customer?.code.toLowerCase() === code.toLowerCase();
  useEffect(() => {
    if (!code || own) return;
    let stale = false;
    const t = setTimeout(async () => {
      // No signal: saving will say.
      const r = await checkCustomerCode(code, id).catch(() => null);
      if (!stale && r?.ok) setOwner(r.data ? { typed: code, ...r.data } : null);
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [code, own, id]);
  // Only about what's in the box now.
  return owner && owner.typed === code && !own ? tr("Customer code {code} is already used by {name}. Enter a different one.", { code: owner.code, name: owner.name }) : null;
}

/** The same for the business name: orders are linked to customers by it. */
function useNameTaken(typed: string, customer: Customer | null) {
  const tr = useT();
  const [twin, setTwin] = useState<{ typed: string; code: string; name: string } | null>(null);
  const name = typed.trim();
  const id = customer?.id ?? null;
  const own = customer?.name === name;
  useEffect(() => {
    if (!name || own) return;
    let stale = false;
    const t = setTimeout(async () => {
      const r = await checkCustomerName(name, id).catch(() => null);
      if (!stale && r?.ok) setTwin(r.data ? { typed: name, ...r.data } : null);
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [name, own, id]);
  return twin && twin.typed === name && !own
    ? tr("There's already a customer called “{name}” ({code}). Orders are linked by name, so give this one its own: add the suburb, for example.", { name: twin.name, code: twin.code })
    : null;
}

export function CustomerForm({
  customer,
  onDone,
  onDeleted,
  isAdmin,
  sales,
}: {
  customer: Customer | null;
  onDone: () => void;
  /** After deleting (else onDone): the customer's own page has nowhere to stay. */
  onDeleted?: () => void;
  isAdmin: boolean;
  sales: boolean;
}) {
  const tr = useT();
  // Sales staff see the account code and on/off switch but can't change them (the server ignores them from sales too).
  const office = sales ? tr("Set by the office.") : undefined;
  const [state, form] = useKeptForm(saveCustomer);
  const [code, setCode] = useState(customer?.code ?? "");
  const taken = useCodeTaken(code, customer);
  const [name, setName] = useState(customer?.name ?? "");
  const nameTaken = useNameTaken(name, customer);
  const [loginEmail, setLoginEmail] = useState(customer?.login?.email ?? "");
  // The code is how they sign in, and the login's email is who does: say so when either changes.
  const [password, setPassword] = useState("");
  const codeChanged = !!customer && !!code.trim() && code.trim() !== customer.code;
  const newOwner = !!customer?.login && loginEmail.trim().toLowerCase() !== customer.login.email;
  // The email is already an owner's login: this shop can join it (unless it has a login of its own).
  // Either email counts: the login one, or (with that blank) the contact one.
  const [contactEmail, setContactEmail] = useState(customer?.email ?? "");
  const loginUse = useEmailUse(loginEmail, customer?.id ?? null);
  const contactUse = useEmailUse(customer?.login ? "" : contactEmail, customer?.id ?? null);
  const byContact = !loginEmail.trim() || loginEmail.trim().toLowerCase() === contactEmail.trim().toLowerCase();
  const emailOwner = (byContact ? contactUse : loginUse)?.owner ?? null;
  const [sameOwner, setSameOwner] = useState(false);
  const joinOwner = (on: boolean) => {
    setSameOwner(on);
    // Ticked by the contact email: that's the owner's login, so it's this shop's too.
    if (byContact) setLoginEmail(on ? contactEmail.trim() : "");
  };
  const ownerBox = emailOwner && !customer?.login && <SameOwner owner={emailOwner} checked={sameOwner} onChange={joinOwner} />;
  const attach = !!emailOwner && !customer?.login && sameOwner;
  const sharedWith = customer?.login?.otherShops ?? [];
  const shops = sharedWith.map((x) => `${x.name} (${x.code})`).join(", ");
  const [scope, setScope] = useState<"own" | "all" | null>(null);
  const [removing, startRemove] = useTransition();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Whether the code signs them in, now or once this is saved.
  const hasLogin = !!loginEmail.trim() && (!!customer?.login || password.length >= 8);
  const vars = { code: code.trim() || customer?.code || tr("Customer code") };
  const codeSignIn = attach
    ? { ok: true, text: tr("After saving, the owner can sign in with {code} and their password, straight into this shop.", vars) }
    : !hasLogin
    ? { ok: false, text: tr(customer ? "Can't sign in with the code yet: enter a login email and password below." : "The customer can sign in with this code once it's saved with a login email and password.") }
    : password.length >= 8
      ? { ok: true, text: tr("After saving, the customer can sign in with {code} and the new password. Tell them what it is.", vars) }
      : customer?.login?.startingPassword
        ? { ok: false, text: tr("Can't sign in with the code yet: still on the starting password. Set a new password below and the code works straight away, or the customer signs in with their email first and chooses their own.") }
        : { ok: true, text: tr(codeChanged ? "After saving, the customer can sign in with {code} and their password." : "Ready: the customer can sign in with {code} and their password.", vars) };
  useEffect(() => {
    if (state?.ok) onDone();
  }, [state, onDone]);

  return (
    <KeptForm form={form} className="space-y-4">
      {customer && <input type="hidden" name="id" value={customer.id} />}
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <Field label={tr("Customer code")} hint={office ?? (customer ? tr("Stays with the shop when the owner changes. Customers can sign in with it.") : tr("Leave blank to get the next code."))}>
          <input name="code" disabled={sales} value={code} onChange={(e) => setCode(e.target.value)} placeholder={customer ? undefined : tr("Automatic")} autoComplete="off" className={cx(inputCls, "font-mono", taken && TAKEN)} />
          {taken && <span role="alert" className="mt-1 block text-xs font-medium text-red-700 [[data-error]_&]:hidden">{taken}</span>}
        </Field>
        <Field label={tr("Business name")} hint={tr("Orders with this exact customer name are linked to this customer.")}>
          <input name="name" required defaultValue={customer?.name} onChange={(e) => setName(e.target.value)} className={cx(inputCls, nameTaken && TAKEN)} />
          {nameTaken && <span role="alert" className="mt-1 block text-xs font-medium text-red-700 [[data-error]_&]:hidden">{nameTaken}</span>}
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr("Phone")} hint={tr("Also used to match orders.")}>
          <input name="phone" type="tel" defaultValue={customer?.phone ?? ""} className={inputCls} />
        </Field>
        <Field label={tr("Contact email")}>
          <input name="email" type="email" defaultValue={customer?.email ?? ""} onChange={(e) => setContactEmail(e.target.value)} className={inputCls} />
        </Field>
      </div>
      {byContact && (ownerBox || (!customer?.login && contactUse && contactUse.contactOf.length > 0 && <SameContact shops={contactUse.contactOf} />))}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field label={tr("Delivery address")}>
          <AddressInput name="address" defaultValue={customer?.address ?? ""} inputClassName={inputCls} />
        </Field>
        <Field label={tr("ABN")}>
          <input name="abn" defaultValue={customer?.abn ?? ""} className={inputCls} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={tr("Payment terms")} hint={tr("Invoice terms let them choose “Pay by invoice” at checkout.")}>
          <select name="paymentTerms" defaultValue={customer?.paymentTerms ?? "prepay"} className={inputCls}>
            {Object.entries(PAYMENT_TERMS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("Sales stage")} hint={tr("Also on the Sales Pipeline page.")}>
          <select name="salesStage" defaultValue={customer?.salesStage ?? "won"} className={inputCls}>
            {SALES_STAGES.map((s) => (
              <option key={s} value={s}>
                {tr(STAGE_INFO[s].label)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr("Credit limit ($, optional)")} hint={tr("Max unpaid balance on invoice orders.")}>
          <input name="creditLimit" inputMode="decimal" defaultValue={customer?.creditLimitCents != null ? (customer.creditLimitCents / 100).toFixed(0) : ""} className={inputCls} />
        </Field>
      </div>
      <label className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 text-sm">
        <input type="hidden" name="mustPayFirstSet" value="1" />
        <input type="checkbox" name="mustPayFirst" defaultChecked={customer?.mustPayFirst ?? false} className="mt-0.5" />
        <span>
          <span className="font-medium text-slate-900">{tr("Must pay before ordering")}</span>
          <span className="block text-xs text-slate-500">
            {tr("No “Pay by invoice”, whatever the payment terms. In the shop they pay by card, or by bank transfer: then the order waits as “Pending payment” and goes ahead once you record the payment.")}
          </span>
        </span>
      </label>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">{tr("Fixed delivery days")}</legend>
        <input type="hidden" name="deliveryDaysSet" value="1" />
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day, i) => (
            <label key={day} className="cursor-pointer">
              <input type="checkbox" name="deliveryDays" value={i + 1} defaultChecked={customer?.deliveryDays.includes(i + 1)} className="peer sr-only" />
              <span className="block rounded-md border border-line px-3 py-1.5 text-sm peer-checked:border-blue-500 peer-checked:bg-blue-50 peer-checked:text-blue-700 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-300">{tr(day)}</span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-slate-500">{tr("Their orders go on the next of these days, e.g. every Friday. None ticked: the next delivery day. You can still change the day on each order.")}</p>
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="approved" defaultChecked={customer?.approved ?? true} /> {" "}{tr("Approved to order")}</label>
        <label className={cx("flex items-center gap-2", sales && "text-slate-400")}>
          <input type="checkbox" name="active" disabled={sales} defaultChecked={customer?.active ?? true} /> {" "}{tr("Active")}</label>
        {office && <span className="text-xs text-slate-400">{tr("Active is set by the office.")}</span>}
      </div>

      <fieldset className="space-y-3 rounded-xl border border-line p-3">
        <legend className="px-1 text-xs font-semibold text-slate-700">{tr("Customer portal login")}</legend>
        {/* The same code as at the top of the form: typing in either changes both, and only the top one is sent. */}
        <Field label={tr("Customer code sign-in")} hint={office ?? tr("Signs in with this code or the login email, with the same password. Same code as above.")}>
          <input disabled={sales} value={code} onChange={(e) => setCode(e.target.value)} placeholder={customer?.code ?? tr("Automatic")} autoComplete="off" autoCapitalize="characters" spellCheck={false} className={cx(inputCls, "font-mono", taken && TAKEN)} />
          {taken && <span className="mt-1 block text-xs font-medium text-red-700">{taken}</span>}
        </Field>
        <p className={cx("rounded-lg px-3 py-2 text-xs", codeSignIn.ok ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900")}>{codeSignIn.text}</p>
        {codeChanged && (customer.login || customer.email) && (
          <label className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <input type="checkbox" name="emailCode" defaultChecked /> {tr("Email them their new code (the old one, {code}, will stop working)", { code: customer.code })}
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr("Login email")}>
            <input name="loginEmail" type="email" autoComplete="off" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} className={inputCls} />
          </Field>
          <Field label={tr("Contact name")}>
            <input name="loginName" autoComplete="off" defaultValue={customer?.login?.name ?? ""} className={inputCls} />
          </Field>
        </div>
        {!byContact && ownerBox}
        {!attach && (
          <Field
            label={customer?.login ? tr("New password (leave blank to keep)") : tr("Password")}
            hint={sharedWith.length > 0 && scope !== "own" ? tr("At least 8 characters. It changes for the owner's other shops too: {shops}.", { shops }) : tr("At least 8 characters.")}
          >
            <input name="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" className={inputCls} />
          </Field>
        )}
        {sharedWith.length > 0 && !newOwner && <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-600">{tr("This login also opens the owner's other shops: {shops}.", { shops })}</p>}
        {newOwner && sharedWith.length > 0 && (
          <fieldset className="space-y-2 rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
            <legend className="sr-only">{tr("Who the new email is for")}</legend>
            <p>{tr("This login also opens the owner's other shops: {shops}.", { shops })}</p>
            <label className="flex items-start gap-2">
              <input type="radio" name="loginScope" value="own" className="mt-0.5" checked={scope === "own"} onChange={() => setScope("own")} />
              {tr("A login for this shop only (a manager, say). The owner keeps theirs. Set a password above.")}
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="loginScope" value="all" className="mt-0.5" checked={scope === "all"} onChange={() => setScope("all")} />
              {tr("The owner's new email, for all their shops.")}
            </label>
            <p className="text-xs">{tr("If this shop has been sold: take it off the owner's login below first, then give the new owner a login.")}</p>
          </fieldset>
        )}
        {newOwner && sharedWith.length === 0 && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{tr("New owner? Set a new password too: the customer code stays the same, so the old owner could still sign in with it and the old password.")}</p>
        )}
        {customer?.login &&
          [customer.login, ...customer.login.alsoLogins].map((l, i) => (
            <button
              key={l.email}
              type="button"
              disabled={removing}
              onClick={() =>
                startRemove(async () => {
                  await removeCustomerLogin(customer.id, l.email);
                  onDone();
                })
              }
              className={btn("danger", "sm", "mr-2 max-w-full")}
            >
              <span className="truncate">
                {i === 0 && sharedWith.length > 0
                  ? tr("Take this shop off {email}'s login", { email: l.email })
                  : customer.login!.alsoLogins.length > 0
                    ? tr("Remove login {email}", { email: l.email })
                    : tr("Remove portal login")}
              </span>
            </button>
          ))}
      </fieldset>

      <FormError message={state && !state.ok ? state.error : null} />
      {deleteError && <FormError message={deleteError} />}
      <SubmitButton className="w-full">{customer ? tr("Save changes") : tr("Add customer")}</SubmitButton>
      {customer && isAdmin && (
        <button
          type="button"
          disabled={removing}
          className={btn("ghost", "md", "w-full text-red-600")}
          onClick={() => {
            if (!confirm(`Delete ${customer.name}?\n\nTheir portal login, saved addresses, cart and price list are removed. Delivery orders stay but are no longer linked to them.`)) return;
            startRemove(async () => {
              const r = await deleteCustomer(customer.id);
              if (r.ok) (onDeleted ?? onDone)();
              else setDeleteError(r.error);
            });
          }}
        >
          {tr("Delete customer")}</button>
      )}
    </KeptForm>
  );
}

/** The pipeline stages as big buttons, the current one marked; tapping one saves it. */
function StagePicker({ current, onPick }: { current: SalesStage; onPick: (stage: SalesStage) => Promise<void> }) {
  const tr = useT();
  const [saving, setSaving] = useState<SalesStage | null>(null);
  return (
    <div className="space-y-2">
      <p className="text-sm text-slate-500">{tr("Where is this customer now?")}</p>
      {SALES_STAGES.map((st) => {
        const on = st === current;
        return (
          <button
            key={st}
            type="button"
            disabled={saving !== null}
            onClick={async () => {
              if (on) return;
              setSaving(st);
              await onPick(st);
            }}
            className={cx(
              "flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left ring-1 transition-[background-color,scale] active:scale-[0.99] disabled:opacity-70",
              on ? "bg-blue-50 ring-blue-300" : "ring-line hover:bg-slate-50",
            )}
          >
            <span className={cx("size-3 shrink-0 rounded-full", STAGE_INFO[st].dot)} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-slate-900">{tr(STAGE_INFO[st].label)}</span>
              <span className="block text-xs text-slate-500">{tr(STAGE_INFO[st].hint)}</span>
            </span>
            {saving === st ? <Spinner className="size-4" /> : on && <span className="text-xs font-medium text-blue-700">{tr("Now")}</span>}
          </button>
        );
      })}
    </div>
  );
}
