"use client";

import { CheckCircle2, MessageSquareText, Search, Send, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { continueCampaign, haltCampaign, sendCampaign, sendTestSms, setConsent, setMobile, setReorderTexts } from "@/app/actions/sms";
import { FormError, Modal, Toast, type ToastMessage } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import Link from "@/components/link";
import { LoadMore, usePaged } from "@/components/load-more";
import { Badge, btn, Card, CardHeader, cx, EmptyState, Field, inputCls, PageHeader, Spinner } from "@/components/ui";
import type { ActionResult } from "@/lib/action";
import { daysBetween } from "@/lib/follow-up";
import type { listCampaigns, listReplies, SmsContact } from "@/lib/sms-campaigns";
import { composeSms, MAX_SMS_BODY, showMobile, smsSegments } from "@/lib/sms-text";
import { STORE_TYPE_KEYS, STORE_TYPES } from "@/lib/store-types";

type Result = ActionResult<unknown>;
type Campaign = Omit<Awaited<ReturnType<typeof listCampaigns>>[number], "createdAt" | "stoppedAt"> & { at: string; stopped: boolean };
type Reply = Omit<Awaited<ReturnType<typeof listReplies>>[number], "at"> & { at: string };
type Setup = { enabled: boolean; from: string | null; twoWay: boolean; inbound: string; orderLink: string };

const TABS = { write: "Write", history: "History", contacts: "Who gets texts", replies: "Replies" } as const;
type Tab = keyof typeof TABS;

/** Agreed, has a mobile, and hasn't opted out. */
const canText = (c: SmsContact) => !!c.consentAt && !!c.mobile && !c.optedOut;

export function SmsClient(p: { isAdmin: boolean; today: string; setup: Setup; reorderTexts: boolean; contacts: SmsContact[]; campaigns: Campaign[]; replies: Reply[] }) {
  const tr = useT();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("write");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const say = (r: Result) => setToast({ id: Date.now(), tone: r.ok ? "ok" : "warn", text: r.ok ? (r.message ?? "Saved") : r.error });
  // While something is going out, the counts follow it.
  const sending = p.campaigns.some((c) => !c.stopped && (c.queued > 0 || c.sending > 0));
  useEffect(() => {
    if (!sending) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [sending, router]);

  return (
    <div>
      <PageHeader title="Text Messages" subtitle="Text customers who agreed to it: offers, news, and reminders to order." />
      {!p.setup.enabled && <SetupCard inbound={p.setup.inbound} />}
      <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto [scrollbar-width:none]">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cx("shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors", tab === t ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100")}
          >
            {tr(TABS[t])}
            {t === "contacts" && <span className="ml-1.5 text-xs opacity-70">{p.contacts.filter(canText).length}</span>}
            {t === "replies" && p.replies.length > 0 && <span className="ml-1.5 text-xs opacity-70">{p.replies.length}</span>}
          </button>
        ))}
      </div>
      {tab === "write" && (
        <Write
          {...p}
          say={say}
          onContacts={() => setTab("contacts")}
          onSent={(r) => {
            say(r);
            setTab("history");
          }}
        />
      )}
      {tab === "history" && <History campaigns={p.campaigns} say={say} />}
      {tab === "contacts" && <Contacts contacts={p.contacts} isAdmin={p.isAdmin} say={say} />}
      {tab === "replies" && <Replies replies={p.replies} twoWay={p.setup.twoWay} />}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </div>
  );
}

function SetupCard({ inbound }: { inbound: string }) {
  const tr = useT();
  return (
    <Card className="mb-4">
      <CardHeader title="Texts aren't switched on yet" subtitle="You can write messages and record who agreed to texts now; sending needs a Twilio account." />
      <ol className="list-decimal space-y-1.5 py-3 pr-4 pl-9 text-sm text-slate-700">
        <li>{tr("Open an account at twilio.com, add credit, and buy an Australian mobile number that can send and receive texts.")}</li>
        <li>
          {tr("In Twilio, open the number and set “A message comes in” to this address (POST), so STOP and replies reach us:")}{" "}
          <code className="rounded bg-slate-100 px-1 font-mono text-xs break-all">{inbound}</code>
        </li>
        <li>
          {tr("In Vercel → Settings → Environment Variables, add these three, then redeploy:")} <code className="font-mono text-xs">TWILIO_ACCOUNT_SID</code>, <code className="font-mono text-xs">TWILIO_AUTH_TOKEN</code>, <code className="font-mono text-xs">TWILIO_FROM</code> ({tr("the number, as +614…")})
        </li>
      </ol>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------

// Customers read English or Chinese whatever the office's own language, so both are here.
const TEMPLATES: { label: string; en: string; zh: string }[] = [
  { label: "Time to order", en: "Hi {name}, running low on anything? Order online today and we'll bring it on the next run.", zh: "{name}您好，货快用完了吗？今天网上下单，下一趟车就送到。" },
  { label: "Offer", en: "Hi {name}, this week only: 10% off all coffee cups and lids. Order online to get it.", zh: "{name}您好，本周特惠：咖啡杯和杯盖全部9折，网上下单即享。" },
  { label: "Holiday hours", en: "Hi {name}, we're closed for the holiday on Friday. Please order by Wednesday for delivery before then.", zh: "{name}您好，周五放假不送货，请在周三前下单，我们节前送到。" },
];

const WHO = {
  due: "Regulars due to reorder",
  quiet14: "No order for 14 days or more",
  quiet30: "No order for 30 days or more",
  quiet60: "No order for 60 days or more",
  never: "Never ordered",
  all: "Everyone who gets texts",
  none: "Choose by hand",
} as const;
type Who = keyof typeof WHO;

function inWho(c: SmsContact, who: Who, today: string) {
  if (who === "none") return false;
  if (who === "all") return true;
  if (who === "due") return c.due;
  if (who === "never") return !c.lastOrderOn;
  return !!c.lastOrderOn && daysBetween(c.lastOrderOn, today) >= Number(who.slice(5));
}

function Write({ contacts, today, setup, reorderTexts, isAdmin, say, onSent, onContacts }: { contacts: SmsContact[]; today: string; setup: Setup; reorderTexts: boolean; isAdmin: boolean; say: (r: Result) => void; onSent: (r: Result) => void; onContacts: () => void }) {
  const tr = useT();
  const [body, setBody] = useState("");
  const [withLink, setWithLink] = useState(true);
  const [who, setWho] = useState<Who>("due");
  const [type, setType] = useState("");
  // Ticks and unticks by hand, on top of the group chosen.
  const [byHand, setByHand] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [testTo, setTestTo] = useState("");
  // The send's own id: made when the confirmation opens, so a double tap is one send.
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const able = useMemo(() => contacts.filter(canText), [contacts]);
  const isPicked = (c: SmsContact) => byHand[c.id] ?? (inWho(c, who, today) && (!type || c.storeType === type));
  const picked = able.filter(isPicked);
  // In the group, but they can't be texted.
  const left = contacts.filter((c) => !canText(c) && who !== "none" && inWho(c, who, today) && (!type || c.storeType === type)).length;
  const s = search.trim().toLowerCase();
  const list = able.filter((c) => !s || [c.name, c.code, c.mobile].some((v) => v?.toLowerCase().includes(s)));
  const shown = [...list].sort((a, b) => Number(isPicked(b)) - Number(isPicked(a)));
  const { visible, remaining, more } = usePaged(shown, `${search}|${who}|${type}`, 40);

  const compose = (c: Pick<SmsContact, "name" | "code">) =>
    composeSms({ body: body || tr("Your message"), name: c.name, code: c.code, link: withLink ? setup.orderLink : null, optOut: setup.twoWay || !setup.enabled ? { kind: "reply" } : { kind: "link", url: setup.orderLink.replace(/\/order$/, "/s/xxxxxxxxx") } });
  const sample = compose(picked[0] ?? { name: "Golden Dumpling", code: "C1001" });
  const seg = smsSegments(sample);
  const parts = picked.reduce((t, c) => t + smsSegments(compose(c)).parts, 0);

  const send = () =>
    start(async () => {
      setError(null);
      const r = await sendCampaign({ id: confirm!, body, orderLink: withLink, customerIds: picked.map((c) => c.id) }).catch((): Result => ({ ok: false, error: "That didn't go through. Check your connection and try again." }));
      // Kept open with the same id on a lost connection, so trying again can't send it twice.
      if (!r.ok) return setError(r.error);
      setConfirm(null);
      setBody("");
      setByHand({});
      onSent(r);
    });

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_22rem]">
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader title="Message" />
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATES.flatMap((t) =>
                (["en", "zh"] as const).map((l) => (
                  <button key={t.label + l} type="button" className={btn("secondary", "sm")} onClick={() => setBody(t[l])}>
                    {tr(t.label)} · {l === "en" ? "English" : "中文"}
                  </button>
                )),
              )}
            </div>
            <label className="block">
              <span className="sr-only">{tr("Message")}</span>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={MAX_SMS_BODY}
                rows={5}
                placeholder={tr("e.g. Hi {name}, this week only: 10% off all coffee cups.")}
                className={cx(inputCls, "h-auto py-2 leading-relaxed")}
              />
            </label>
            <p className="text-xs text-slate-500">
              {tr("{name} becomes the business name, {code} their customer code.")}{" "}
              {tr(seg.parts === 1 ? "{chars} characters with the opt-out line: 1 part." : "{chars} characters with the opt-out line: {parts} parts.", { chars: seg.chars, parts: seg.parts })}{" "}
              {seg.unicode && tr("With Chinese characters or emoji, each part holds about 70 characters instead of 160, so it costs more.")}
            </p>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} /> {tr("Add the link to order online")}
            </label>
            <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
              <Field label="Send a test to my mobile" className="min-w-44 flex-1">
                <input value={testTo} onChange={(e) => setTestTo(e.target.value)} type="tel" placeholder="0412 345 678" className={inputCls} />
              </Field>
              <button type="button" disabled={busy || !body.trim() || !testTo.trim()} className={btn("secondary")} onClick={() => start(async () => say(await sendTestSms(testTo, body, withLink)))}>
                {tr("Send test")}
              </button>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Who gets it"
            subtitle={able.length ? undefined : "Nobody has agreed to texts yet."}
            action={
              <button type="button" onClick={onContacts} className="shrink-0 text-xs font-medium text-blue-600 hover:underline">
                {tr("Who gets texts")} →
              </button>
            }
          />
          <div className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Group">
                <select
                  value={who}
                  onChange={(e) => {
                    setWho(e.target.value as Who);
                    setByHand({});
                  }}
                  className={inputCls}
                >
                  {(Object.keys(WHO) as Who[]).map((k) => (
                    <option key={k} value={k}>
                      {tr(WHO[k])} ({able.filter((c) => inWho(c, k, today)).length})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Kind of store">
                <select
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value);
                    setByHand({});
                  }}
                  className={inputCls}
                >
                  <option value="">{tr("All")}</option>
                  {STORE_TYPE_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {tr(STORE_TYPES[k])}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {left > 0 && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {tr("{n} more in this group can't be texted: not agreed yet, no mobile, or opted out.", { n: left })}
              </p>
            )}
            {able.length > 0 && (
              <>
                <SearchInput value={search} onChange={setSearch} />
                <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line text-sm">
                  {visible.map((c) => (
                    <li key={c.id}>
                      <label className="flex items-center gap-3 px-3 py-2 hover:bg-slate-50">
                        <input type="checkbox" checked={isPicked(c)} onChange={(e) => setByHand((h) => ({ ...h, [c.id]: e.target.checked }))} />
                        <span className="min-w-0 flex-1 truncate">{c.name}</span>
                        <span className="shrink-0 text-xs text-slate-500 tabular-nums">{showMobile(c.mobile!)}</span>
                      </label>
                    </li>
                  ))}
                  <LoadMore remaining={remaining} onMore={more} />
                </ul>
              </>
            )}
          </div>
        </Card>
      </div>

      <div className="space-y-4 lg:sticky lg:top-4">
        <Card>
          <CardHeader title="Preview" subtitle={setup.enabled ? tr("Sent from {number}", { number: showMobile(setup.from ?? "") }) : undefined} />
          <div className="p-4">
            <p className="rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-line text-slate-900">{sample}</p>
            <dl className="mt-4 space-y-1.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">{tr("Customers")}</dt>
                <dd className="font-semibold tabular-nums">{picked.length}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">{tr("Parts charged")}</dt>
                <dd className="font-semibold tabular-nums">{body.trim() ? parts : "—"}</dd>
              </div>
            </dl>
            <button
              type="button"
              disabled={!setup.enabled || !body.trim() || !picked.length}
              className={btn("primary", "md", "mt-4 w-full")}
              onClick={() => {
                setError(null);
                setConfirm(crypto.randomUUID());
              }}
            >
              <Send className="size-4" /> {tr(picked.length === 1 ? "Send to 1 customer" : "Send to {n} customers", { n: picked.length })}
            </button>
            <p className="mt-2 text-center text-xs text-slate-500">{tr("Goes out straight away, between 8am and 8pm.")}</p>
          </div>
        </Card>
        <ReorderCard on={reorderTexts} isAdmin={isAdmin} due={able.filter((c) => c.due)} say={say} />
      </div>

      <Modal open={confirm !== null} onClose={() => !busy && setConfirm(null)} title={tr("Send this text?")} stayOpen={busy}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {tr(picked.length === 1 ? "1 customer gets this now ({parts} parts charged). It can't be taken back." : "{n} customers get this now ({parts} parts charged). It can't be taken back.", { n: picked.length, parts })}
          </p>
          <p className="rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-line">{sample}</p>
          <FormError message={error} />
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} className={btn("secondary")} onClick={() => setConfirm(null)}>
              {tr("Cancel")}
            </button>
            <button type="button" disabled={busy} className={btn("primary")} onClick={send}>
              {busy ? <Spinner /> : <Send className="size-4" />} {tr("Send the text")}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ReorderCard({ on, isAdmin, due, say }: { on: boolean; isAdmin: boolean; due: SmsContact[]; say: (r: Result) => void }) {
  const tr = useT();
  const [busy, start] = useTransition();
  return (
    <Card className="p-4">
      <label className="flex items-start gap-2.5 text-sm">
        <input type="checkbox" className="mt-0.5" checked={on} disabled={!isAdmin || busy} onChange={(e) => start(async () => say(await setReorderTexts(e.target.checked)))} />
        <span>
          <span className="font-medium text-slate-900">{tr("Remind regulars by text automatically")}</span>
          <span className="mt-0.5 block text-xs text-slate-500">
            {tr("Each morning, customers who order regularly and have reached their usual gap without ordering get one text with the order link. Once per gap; in Chinese to customers who use the shop in Chinese.")}
          </span>
        </span>
      </label>
      <p className="mt-2 text-xs text-slate-600">
        {due.length ? tr("Due today: {names}", { names: due.slice(0, 5).map((c) => c.name).join(", ") + (due.length > 5 ? ` +${due.length - 5}` : "") }) : tr("Nobody is due a reminder today.")}
      </p>
    </Card>
  );
}

function SearchInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const tr = useT();
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={tr("Search name, code, mobile")} aria-label={tr("Search name, code, mobile")} className={cx(inputCls, "pl-9")} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function History({ campaigns, say }: { campaigns: Campaign[]; say: (r: Result) => void }) {
  const tr = useT();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState<string | null>(null);
  if (!campaigns.length) return <Card><EmptyState icon={MessageSquareText} title="No texts sent yet" /></Card>;
  return (
    <div className="space-y-3">
      {campaigns.map((c) => {
        const going = !c.stopped && (c.queued > 0 || c.sending > 0);
        const done = c.total - c.queued - c.sending;
        return (
          <Card key={c.id} className="p-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <span>{tr(c.at)}</span>
              <span>· {c.kind === "reorder" ? tr("Automatic reminder") : (c.by ?? tr("Staff"))}</span>
              <span className="ml-auto flex flex-wrap gap-1.5">
                {going && <Badge tone="blue">{tr("Sending {done} of {total}", { done, total: c.total })}</Badge>}
                {c.sent > 0 && <Badge tone="green">{tr("Sent {n}", { n: c.sent })}</Badge>}
                {c.delivered > 0 && <Badge tone="green">{tr("Arrived {n}", { n: c.delivered })}</Badge>}
                {c.failed > 0 && <Badge tone="red">{tr("Failed {n}", { n: c.failed })}</Badge>}
                {c.skipped > 0 && <Badge>{tr("Skipped {n}", { n: c.skipped })}</Badge>}
                {!going && c.queued > 0 && <Badge tone="amber">{tr("Not sent {n}", { n: c.queued })}</Badge>}
              </span>
            </div>
            <p className="mt-2 text-sm break-words whitespace-pre-line text-slate-900">{c.body}</p>
            {going && (
              <div className="mt-3 h-1 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-blue-600 transition-[width] duration-500" style={{ width: `${Math.round((done / c.total) * 100)}%` }} />
              </div>
            )}
            {c.error && (
              <p className="mt-3 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {tr(c.error)}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
              {going && (
                <button type="button" disabled={busy} className={btn("danger", "sm")} onClick={() => start(async () => say(await haltCampaign(c.id)))}>
                  {tr("Stop sending")}
                </button>
              )}
              {c.queued > 0 && (
                // Also while it looks to be going: a send that was cut off is carried on from here.
                <button type="button" disabled={busy} className={btn("secondary", "sm")} onClick={() => start(async () => say(await continueCampaign(c.id)))}>
                  {tr("Continue sending")}
                </button>
              )}
              {c.problems.length > 0 && (
                <button type="button" className={btn("ghost", "sm")} onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                  {tr(open === c.id ? "Hide who didn't get it" : "Who didn't get it")}
                </button>
              )}
            </div>
            {open === c.id && (
              <ul className="mt-2 max-h-60 divide-y divide-line overflow-y-auto rounded-lg border border-line text-sm">
                {c.problems.map((m) => (
                  <li key={m.phone} className="flex flex-wrap items-baseline gap-x-3 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate">{m.name}</span>
                    <span className="text-xs text-slate-500 tabular-nums">{showMobile(m.phone)}</span>
                    <span className="w-full text-xs text-slate-500">{tr(m.error ?? "")}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

const FILTERS = { yes: "Gets texts", ask: "Not agreed yet", nomobile: "No mobile", out: "Opted out" } as const;
type Filter = keyof typeof FILTERS;
const filterOf = (c: SmsContact): Filter => (c.optedOut ? "out" : !c.mobile ? "nomobile" : c.consentAt ? "yes" : "ask");
const VIA = { register: "when signing up", portal: "on their profile", office: "recorded by the office" } as const;

function Contacts({ contacts, isAdmin, say }: { contacts: SmsContact[]; isAdmin: boolean; say: (r: Result) => void }) {
  const tr = useT();
  const [filter, setFilter] = useState<Filter>("ask");
  const [search, setSearch] = useState("");
  const [ordered, setOrdered] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, start] = useTransition();
  const s = search.trim().toLowerCase();
  const list = contacts.filter((c) => filterOf(c) === filter && (!ordered || c.lastOrderOn) && (!s || [c.name, c.code, c.mobile].some((v) => v?.toLowerCase().includes(s))));
  const { visible, remaining, more } = usePaged(list, `${filter}|${search}|${ordered}`);
  return (
    <div className="space-y-3">
      <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs leading-relaxed text-slate-600">
        {tr("By law (the Spam Act), only customers who agreed can get offers and reminders by text, and the business has to be able to show they did. Customers can agree when they sign up or on their profile; record it here when they tell you. A number that opted out can only be turned back on by its owner.")}
      </p>
      <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f} className={cx("shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ring-1 ring-inset", filter === f ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-line")}>
            {tr(FILTERS[f])} <span className="opacity-60">{contacts.filter((c) => filterOf(c) === f).length}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-52 flex-1">
          <SearchInput value={search} onChange={setSearch} />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={ordered} onChange={(e) => setOrdered(e.target.checked)} /> {tr("Has ordered")}
        </label>
        {isAdmin && filter === "ask" && list.length > 1 && (
          <button
            type="button"
            className={btn("secondary", "sm")}
            onClick={() => {
              setSure(false);
              setBulk(true);
            }}
          >
            <CheckCircle2 className="size-3.5" /> {tr("All {n} agreed…", { n: list.length })}
          </button>
        )}
      </div>
      <Card>
        {list.length === 0 && <EmptyState icon={MessageSquareText} title="Nobody here" />}
        <ul className="divide-y divide-line">
          {visible.map((c) => (
            <ContactRow key={c.id} c={c} say={say} />
          ))}
        </ul>
        <LoadMore remaining={remaining} onMore={more} />
      </Card>
      <Modal open={bulk} onClose={() => setBulk(false)} title={tr("Record that they agreed")}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{tr("{n} customers will be marked as agreed to texts, with your name and today's date as the record. Texting people who haven't agreed can bring complaints and fines from ACMA.", { n: list.length })}</p>
          <label className="flex items-start gap-2 text-sm text-slate-900">
            <input type="checkbox" className="mt-0.5" checked={sure} onChange={(e) => setSure(e.target.checked)} /> {tr("Each of these customers has agreed to get offers and reminders by text.")}
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={btn("secondary")} onClick={() => setBulk(false)}>
              {tr("Cancel")}
            </button>
            <button
              type="button"
              disabled={!sure || busy}
              className={btn("primary")}
              onClick={() =>
                start(async () => {
                  say(await setConsent(list.map((c) => c.id), true));
                  setBulk(false);
                })
              }
            >
              {busy && <Spinner />} {tr("Record it")}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ContactRow({ c, say }: { c: SmsContact; say: (r: Result) => void }) {
  const tr = useT();
  const [busy, start] = useTransition();
  const [mobile, setMobileText] = useState(c.mobile ? showMobile(c.mobile) : "");
  const saved = c.mobile ? showMobile(c.mobile) : "";
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-sm">
      <div className="min-w-0 flex-1 basis-48">
        <Link href={`/admin/customers/${c.id}`} className="block truncate font-medium text-slate-900 hover:underline">
          {c.name}
        </Link>
        <p className="truncate text-xs text-slate-500">
          <span className="font-mono">{c.code}</span>
          {c.consentAt && c.consentVia && ` · ${tr("Agreed")} ${c.consentAt.slice(0, 10)}, ${tr(VIA[c.consentVia])}`}
        </p>
      </div>
      <div className="w-36">
        <input
          value={mobile}
          onChange={(e) => setMobileText(e.target.value)}
          onBlur={() => {
            if (mobile.trim() === saved) return;
            start(async () => {
              const r = await setMobile(c.id, mobile);
              if (!r.ok) setMobileText(saved);
              say(r);
            });
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          type="tel"
          placeholder={tr("Mobile")}
          aria-label={tr("Mobile")}
          className={inputCls}
        />
      </div>
      {c.optedOut ? (
        <Badge tone="red">{tr("Opted out")}</Badge>
      ) : (
        <label className="flex w-24 items-center gap-2 text-xs text-slate-700">
          <input type="checkbox" checked={!!c.consentAt} disabled={busy} onChange={(e) => start(async () => say(await setConsent([c.id], e.target.checked)))} /> {tr("Agreed")}
          {busy && <Spinner className="size-3" />}
        </label>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------------------------

function Replies({ replies, twoWay }: { replies: Reply[]; twoWay: boolean }) {
  const tr = useT();
  if (!replies.length)
    return (
      <Card>
        <EmptyState icon={MessageSquareText} title="No replies yet">
          {twoWay ? "What customers text back shows here and is emailed to the office." : "Customers can only reply when texts come from a number, not a name."}
        </EmptyState>
      </Card>
    );
  return (
    <Card>
      <ul className="divide-y divide-line">
        {replies.map((r) => (
          <li key={r.id} className="px-4 py-3 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-slate-500">
              {r.customerId ? (
                <Link href={`/admin/customers/${r.customerId}`} className="text-sm font-medium text-slate-900 hover:underline">
                  {r.name}
                </Link>
              ) : (
                <span className="text-sm font-medium text-slate-900">{tr("Unknown number")}</span>
              )}
              <a href={`tel:${r.phone}`} className="tabular-nums hover:underline">{showMobile(r.phone)}</a>
              <span className="ml-auto">{tr(r.at)}</span>
            </p>
            <p className="mt-1 break-words whitespace-pre-line text-slate-800">{r.body}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
