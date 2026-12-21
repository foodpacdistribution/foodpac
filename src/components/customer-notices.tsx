"use client";

import { ChevronDown, Megaphone, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { layoutNotice, type NoticeBlock } from "@/lib/notice-format";
import { useLocale, useT } from "./i18n";
import { cx } from "./ui";

/** Must match CLOSED_NOTICES_COOKIE in lib/notices (server-only, so not imported here). */
const COOKIE = "fp_closed_notices";
/** As long as the slide in globals' notice classes. */
const SLIDE_MS = 320;

/** Remembered in a cookie, so the server leaves it out of the next page too. The last 30 are plenty. */
function rememberClosed(id: string) {
  const was = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]*)`))?.[1] ?? "";
  const ids = [...decodeURIComponent(was).split(",").filter(Boolean), id].slice(-30);
  document.cookie = `${COOKIE}=${encodeURIComponent(ids.join(","))}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}

/**
 * Notices from the office, under the header of the shop and the account: one slim line each
 * (title, and the closed days if it lists any) that opens to the whole notice. Each closes for
 * good on this browser. Ones in the page's language come first.
 */
export function CustomerNotices({ notices, className = "max-w-5xl" }: { notices: { id: string; message: string }[]; className?: string }) {
  const locale = useLocale();
  const [leaving, setLeaving] = useState<string[]>([]);
  const [closed, setClosed] = useState<string[]>([]);
  const shown = useMemo(() => {
    const laid = notices.filter((n) => !closed.includes(n.id)).map((n) => ({ id: n.id, ...layoutNotice(n.message) }));
    // Stable: the office's order (newest first) within each language.
    return laid.sort((a, b) => Number(b.chinese === (locale === "zh")) - Number(a.chinese === (locale === "zh")));
  }, [notices, closed, locale]);
  if (!shown.length) return null;

  const close = (id: string) => {
    rememberClosed(id);
    setLeaving((l) => [...l, id]);
    setTimeout(() => setClosed((c) => [...c, id]), SLIDE_MS);
  };
  const allLeaving = shown.every((n) => leaving.includes(n.id));

  return (
    <div className={cx("notice-fold no-print", allLeaving && "is-shut")}>
      <div className="min-h-0 overflow-hidden">
        <div className="border-b border-amber-200/70 bg-gradient-to-b from-amber-50 to-[#fdf9ef]">
          {shown.map((n, i) => (
            <div key={n.id} className={cx("notice-fold", leaving.includes(n.id) && "is-shut")}>
              <div className="min-h-0 overflow-hidden">
                <Notice notice={n} first={i === 0} onClose={() => close(n.id)} className={className} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Notice({ notice, first, onClose, className }: { notice: ReturnType<typeof layoutNotice> & { id: string }; first: boolean; onClose: () => void; className: string }) {
  const tr = useT();
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const { title, blocks, closedDays, chinese } = notice;
  const summary = closedDays.length ? chinese ? `休息：${closedDays.join("、")}` : `Closed: ${closedDays.join(" · ")}` : (blocks.find((b) => b.kind === "text")?.lines.find(Boolean) ?? "");

  return (
    <div className={cx("mx-auto animate-rise px-4 motion-reduce:animate-none", !first && "border-t border-amber-200/50", className)}>
      <div className="flex min-h-11 items-center gap-2.5 py-1.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-700 ring-1 ring-amber-200/70">
          <Megaphone className="size-3.5" />
        </span>
        {blocks.length ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={bodyId}
            className="group -my-1 flex min-w-0 flex-1 items-center gap-3 rounded-md py-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-amber-400/50"
          >
            <span className="shrink-0 truncate font-semibold text-amber-950 max-sm:shrink">{title}</span>
            <span className={cx("hidden min-w-0 truncate text-amber-900/60 transition-opacity duration-200 sm:block", open && "opacity-0")}>{summary}</span>
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-amber-800 transition-colors group-hover:bg-amber-100">
              <span className="max-sm:sr-only">{tr(open ? "Hide details" : "Details")}</span>
              <ChevronDown className={cx("size-3.5 transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none", open && "rotate-180")} />
            </span>
          </button>
        ) : (
          <p className="min-w-0 flex-1 py-1 text-sm font-medium whitespace-pre-line text-amber-950">{title}</p>
        )}
        <button type="button" onClick={onClose} aria-label={tr("Close")} className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-full text-amber-700/80 transition-colors hover:bg-amber-100 hover:text-amber-900">
          <X className="size-4" />
        </button>
      </div>

      {blocks.length > 0 && (
        <div id={bodyId} className={cx("notice-fold", !open && "is-shut")} inert={!open}>
          <div className="min-h-0 overflow-hidden">
            <div className="pb-3.5 sm:pl-9.5">
              <div className="max-w-2xl space-y-3 rounded-xl bg-white/75 px-4 py-3.5 text-sm leading-6 text-slate-700 shadow-card ring-1 ring-amber-200/60">
                {blocks.map((b, i) => (
                  <Block key={i} block={b} />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Block({ block }: { block: NoticeBlock }) {
  if (block.kind === "text") return <p className="whitespace-pre-line">{block.lines.join("\n")}</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-1.5">
      {block.days.map((d, i) => (
        <div key={i} className="contents">
          <dt className={cx("tabular-nums", d.closed ? "font-semibold text-slate-900" : "text-slate-600")}>{d.when}</dt>
          <dd>
            {d.closed ? (
              <span className="inline-flex items-center rounded-full bg-tomato/10 px-2 py-0.5 text-xs font-semibold tracking-wide text-tomato-dark ring-1 ring-tomato/20">{d.what}</span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-leaf-700">
                <span className="size-1.5 rounded-full bg-leaf-600" />
                {d.what}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
