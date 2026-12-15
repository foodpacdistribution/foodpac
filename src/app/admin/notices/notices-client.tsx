"use client";

import { Megaphone, Send, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { deleteNotice, publishNotice, setNoticeActive } from "@/app/actions/notices";
import { Toast, type ToastMessage } from "@/components/client-ui";
import { Badge, btn, Card, cx, EmptyState, inputCls, PageHeader } from "@/components/ui";
import { useT } from "@/components/i18n";
import { prettyDate } from "@/lib/dates";

type Notice = { id: string; message: string; active: boolean; by: string | null; sentOn: string };

const MAX = 500;

export function NoticesClient({ notices }: { notices: Notice[] }) {
  const tr = useT();
  const [text, setText] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pending, start] = useTransition();
  const [sending, startSend] = useTransition();

  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Updated") : (r.error ?? "Something went wrong"), tone: r.ok ? "ok" : "warn" });
    });

  return (
    <>
      <PageHeader
        title={tr("Customer Notices")}
        subtitle={tr("Write a notice and every customer sees it at the top of the shop and their account once signed in. They can close it; turn it off here to take it down for everyone.")}
      />

      <Card className="mb-4 p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            // Sent: the box empties, ready for the next one. Not sent: what was typed stays.
            startSend(async () => {
              const r = await publishNotice(undefined, fd);
              setToast({ id: Date.now(), text: r.ok ? (r.message ?? "Sent") : (r.error ?? "Something went wrong"), tone: r.ok ? "ok" : "warn" });
              if (r.ok) setText("");
            });
          }}
        >
          <label className="block text-sm font-medium text-slate-700" htmlFor="notice-message">
            {tr("New notice")}
          </label>
          <textarea
            id="notice-message"
            name="message"
            rows={3}
            maxLength={MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={tr("e.g. We're closed on Friday 25 December. Orders placed that day go out on Monday.")}
            className={cx(inputCls, "mt-1.5 h-auto py-2")}
          />
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400 tabular-nums">
              {text.length}/{MAX}
            </span>
            <button disabled={sending || !text.trim()} className={btn("primary")}>
              <Send className="size-4" /> {tr("Send to all customers")}
            </button>
          </div>
        </form>
      </Card>

      {notices.length === 0 ? (
        <Card>
          <EmptyState icon={Megaphone} title={tr("No notices yet")}>
            {tr("Notices you send appear here, to turn off or on again.")}
          </EmptyState>
        </Card>
      ) : (
        <Card className="divide-y divide-line">
          {notices.map((n) => (
            <div key={n.id} className={cx("flex flex-wrap items-start gap-3 px-4 py-3 sm:flex-nowrap", !n.active && "bg-slate-50/60")}>
              <div className="min-w-0 flex-1">
                <p className={cx("text-sm whitespace-pre-line", n.active ? "text-slate-900" : "text-slate-500")}>{n.message}</p>
                <p className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                  <Badge tone={n.active ? "green" : "slate"}>{n.active ? tr("Showing") : tr("Off")}</Badge>
                  {tr(prettyDate(n.sentOn, { day: "numeric", month: "short", year: "numeric" }))}
                  {n.by && ` · ${n.by}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button disabled={pending} onClick={() => run(() => setNoticeActive(n.id, !n.active))} className={btn(n.active ? "secondary" : "primary", "sm")}>
                  {n.active ? tr("Turn off") : tr("Turn on")}
                </button>
                <button
                  disabled={pending}
                  onClick={() => confirm(tr("Delete this notice?")) && run(() => deleteNotice(n.id))}
                  aria-label={tr("Delete")}
                  className={btn("ghost", "icon", "text-slate-400 hover:text-red-600")}
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
            </div>
          ))}
        </Card>
      )}
      <Toast toast={toast} onDone={() => setToast(null)} />
    </>
  );
}
