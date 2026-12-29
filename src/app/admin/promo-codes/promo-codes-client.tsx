"use client";

import { Copy, MessageSquareText, Pencil, Plus, Shuffle, TicketPercent, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { removePromoCode, savePromoCode, setPromoActive } from "@/app/actions/promo-codes";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import { Badge, btn, Card, cx, EmptyState, Field, inputCls, PageHeader, Spinner, type Tone } from "@/components/ui";
import { prettyDate } from "@/lib/dates";
import { aud } from "@/lib/money";

type Code = {
  id: string;
  code: string;
  percentBp: number | null;
  amountCents: number | null;
  minSubtotalCents: number;
  startsOn: string | null;
  endsOn: string | null;
  maxUses: number | null;
  oncePerCustomer: boolean;
  customerId: string | null;
  customer: string | null;
  note: string | null;
  active: boolean;
  uses: number;
  givenCents: number;
};
type Customer = { id: string; name: string; code: string };

/** "10%" or "$20.00". */
const off = (c: Pick<Code, "percentBp" | "amountCents">) => (c.percentBp !== null ? `${c.percentBp / 100}%` : aud(c.amountCents));
const day = (d: string) => prettyDate(d, { day: "numeric", month: "short", year: "numeric" });
const dollars = (cents: number) => (cents / 100).toFixed(2).replace(/\.00$/, "");

function state(c: Code, today: string): { label: string; tone: Tone } {
  if (!c.active) return { label: "Off", tone: "slate" };
  if (c.endsOn && today > c.endsOn) return { label: "Ended", tone: "slate" };
  if (c.maxUses !== null && c.uses >= c.maxUses) return { label: "Used up", tone: "slate" };
  if (c.startsOn && today < c.startsOn) return { label: "Not started", tone: "amber" };
  return { label: "Working", tone: "green" };
}

/** A code nobody would guess: no letters or numbers that look alike. */
function randomCode() {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint32Array(8)), (n) => letters[n % letters.length]).join("");
}

const toastOf = (text: string, ok: boolean): ToastMessage => ({ id: Date.now(), text, tone: ok ? "ok" : "warn" });

/** Ready to paste into a text or WeChat, in both languages. */
function customerMessage(c: Code) {
  const min = c.minSubtotalCents ? aud(c.minSubtotalCents) : null;
  const en = [`Use code ${c.code} at checkout for ${off(c)} off your order${min ? ` over ${min}` : ""} (before GST).`, c.endsOn && `Until ${day(c.endsOn)}.`];
  const [y, m, d] = (c.endsOn ?? "").split("-").map(Number);
  const zh = [`结账时输入优惠码 ${c.code}，${min ? `满 ${min} ` : ""}立减 ${off(c)}（不含 GST）。`, c.endsOn && `有效期至 ${y}年${m}月${d}日。`];
  return `${en.filter(Boolean).join(" ")}\n${zh.filter(Boolean).join("")}`;
}

export function PromoCodesClient({ codes, customers, today }: { codes: Code[]; customers: Customer[]; today: string }) {
  const tr = useT();
  const [editing, setEditing] = useState<Code | "new" | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const say = (text: string, ok = true) => setToast(toastOf(text, ok));
  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      say(r.ok ? (r.message ?? "Updated") : (r.error ?? "Something went wrong"), r.ok);
    });
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say(done);
    } catch {
      say("Couldn't copy. Select the code and copy it by hand.", false);
    }
  };

  return (
    <>
      <PageHeader
        title={tr("Promo Codes")}
        subtitle={tr("Make a code, choose what it takes off, and send it to customers. They type it at checkout, and the discount comes off their goods before GST.")}
        actions={
          <button onClick={() => setEditing("new")} className={btn("primary")}>
            <Plus className="size-4" /> {tr("New promo code")}
          </button>
        }
      />

      {codes.length === 0 ? (
        <Card>
          <EmptyState icon={TicketPercent} title={tr("No promo codes yet")}>
            {tr("Codes you make appear here, with how often each has been used.")}
          </EmptyState>
        </Card>
      ) : (
        <Card className="divide-y divide-line">
          {codes.map((c) => {
            const st = state(c, today);
            const rules = [
              c.minSubtotalCents > 0 && tr("Orders over {min} before GST", { min: aud(c.minSubtotalCents) }),
              c.startsOn && tr("From {day}", { day: tr(day(c.startsOn)) }),
              c.endsOn && tr("Until {day}", { day: tr(day(c.endsOn)) }),
              c.oncePerCustomer ? tr("Once per customer") : tr("Any number of times per customer"),
              c.customer && tr("Only {customer}", { customer: c.customer }),
            ].filter(Boolean);
            return (
              <div key={c.id} className={cx("flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3.5", st.tone === "slate" && "bg-slate-50/60")}>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold break-all text-slate-900">{c.code}</span>
                    <span className="text-sm font-medium text-slate-700">{tr("{amount} off", { amount: off(c) })}</span>
                    <Badge tone={st.tone}>{tr(st.label)}</Badge>
                  </p>
                  <p className="mt-1 text-xs text-slate-500">{rules.join(" · ")}</p>
                  {c.note && <p className="mt-0.5 text-xs text-slate-400">{c.note}</p>}
                </div>
                <div className="w-32 text-sm tabular-nums">
                  <p className="text-slate-900">{c.maxUses === null ? tr("Used {n} times", { n: c.uses }) : tr("Used {n} of {max}", { n: c.uses, max: c.maxUses })}</p>
                  {c.givenCents > 0 && <p className="text-xs text-slate-500">{tr("{amount} given", { amount: aud(c.givenCents) })}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button onClick={() => copy(c.code, "Code copied")} className={btn("secondary", "sm")}>
                    <Copy className="size-3.5" /> {tr("Copy code")}
                  </button>
                  <button onClick={() => copy(customerMessage(c), "Message copied: paste it to your customer")} className={btn("secondary", "sm")}>
                    <MessageSquareText className="size-3.5" /> {tr("Copy message")}
                  </button>
                  <button disabled={pending} onClick={() => run(() => setPromoActive(c.id, !c.active))} className={btn("secondary", "sm")}>
                    {c.active ? tr("Turn off") : tr("Turn on")}
                  </button>
                  <button onClick={() => setEditing(c)} aria-label={tr("Edit")} title={tr("Edit")} className={btn("ghost", "icon", "text-slate-400 hover:text-slate-700")}>
                    <Pencil className="size-4" />
                  </button>
                  {c.uses === 0 && (
                    <button
                      disabled={pending}
                      onClick={() => confirm(tr("Delete this promo code?")) && run(() => removePromoCode(c.id))}
                      aria-label={tr("Delete")}
                      title={tr("Delete")}
                      className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      )}

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" || !editing ? tr("New promo code") : editing.code} stayOpen>
        {editing && (
          <PromoForm
            key={editing === "new" ? "new" : editing.id}
            code={editing === "new" ? null : editing}
            customers={customers}
            onSaved={(m) => {
              setEditing(null);
              say(m);
            }}
          />
        )}
      </Modal>
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}

function PromoForm({ code: c, customers, onSaved }: { code: Code | null; customers: Customer[]; onSaved: (message: string) => void }) {
  const tr = useT();
  const [code, setCode] = useState("");
  const [kind, setKind] = useState<"percent" | "amount">(c?.amountCents != null ? "amount" : "percent");
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          setError(null);
          const r = await savePromoCode(undefined, fd);
          if (r.ok) onSaved(r.message ?? "Saved");
          else setError(r.error);
        });
      }}
    >
      {c ? (
        <input type="hidden" name="id" value={c.id} />
      ) : (
        <Field label="Promo code" hint="3 to 30 letters and numbers. Customers can type it in capitals or not.">
          <span className="flex gap-2">
            <input name="code" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={30} placeholder="SUMMER10" autoComplete="off" spellCheck={false} className={cx(inputCls, "font-mono")} />
            <button type="button" onClick={() => setCode(randomCode())} className={btn("secondary", "md", "shrink-0")}>
              <Shuffle className="size-4" /> {tr("Make one up")}
            </button>
          </span>
        </Field>
      )}

      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">{tr("Discount")}</legend>
        <input type="hidden" name="kind" value={kind} />
        <div className="flex flex-wrap items-center gap-2">
          {(["percent", "amount"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cx("h-9 rounded-lg border px-3 text-sm", kind === k ? "border-blue-500 bg-blue-50 font-medium text-blue-800" : "border-line hover:border-slate-300")}>
              {tr(k === "percent" ? "Percentage" : "Fixed amount")}
            </button>
          ))}
          <span className="relative w-32">
            {kind === "amount" && <span className="pointer-events-none absolute top-2 left-3 text-sm text-slate-400">$</span>}
            <input
              name="value"
              required
              inputMode="decimal"
              aria-label={tr("Discount")}
              defaultValue={c ? (c.percentBp !== null ? String(c.percentBp / 100) : dollars(c.amountCents ?? 0)) : ""}
              placeholder={kind === "percent" ? "10" : "20"}
              className={cx(inputCls, "tabular-nums", kind === "amount" ? "pl-7" : "pr-7")}
            />
            {kind === "percent" && <span className="pointer-events-none absolute top-2 right-3 text-sm text-slate-400">%</span>}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-slate-500">{tr("Comes off the goods before GST, not off the delivery fee.")}</p>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Minimum order before GST ($)" hint="Blank = any order">
          <input name="min" inputMode="decimal" defaultValue={c?.minSubtotalCents ? dollars(c.minSubtotalCents) : ""} className={cx(inputCls, "tabular-nums")} />
        </Field>
        <Field label="Total number of uses" hint="Blank = no limit">
          <input name="maxUses" type="number" min={1} step={1} defaultValue={c?.maxUses ?? ""} className={cx(inputCls, "tabular-nums")} />
        </Field>
        <Field label="First day" hint="Blank = from now">
          <input name="startsOn" type="date" defaultValue={c?.startsOn ?? ""} className={inputCls} />
        </Field>
        <Field label="Last day" hint="Blank = no end. It works until the end of this day.">
          <input name="endsOn" type="date" defaultValue={c?.endsOn ?? ""} className={inputCls} />
        </Field>
      </div>
      <Field label="Who can use it">
        <select name="customerId" defaultValue={c?.customerId ?? ""} className={inputCls}>
          <option value="">{tr("Any customer")}</option>
          {customers.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.code})
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" name="oncePerCustomer" defaultChecked={c?.oncePerCustomer ?? true} /> {tr("Each customer can use it once")}
      </label>
      <Field label="Note for the office (optional)" hint="Customers don't see it.">
        <input name="note" maxLength={200} defaultValue={c?.note ?? ""} className={inputCls} />
      </Field>
      {c && c.uses > 0 && <p className="text-xs text-slate-500">{tr("Orders already placed keep the discount they were given.")}</p>}
      <FormError message={error} />
      <button disabled={saving} className={btn("primary", "lg", "w-full")}>
        {saving && <Spinner />} {tr(c ? "Save changes" : "Create promo code")}
      </button>
    </form>
  );
}
