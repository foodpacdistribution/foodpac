"use client";

import { Megaphone, X } from "lucide-react";
import { useState } from "react";
import { useT } from "./i18n";

/** Must match CLOSED_NOTICES_COOKIE in lib/notices (server-only, so not imported here). */
const COOKIE = "fp_closed_notices";

/** Remembered in a cookie, so the server leaves it out of the next page too. The last 30 are plenty. */
function rememberClosed(id: string) {
  const was = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]*)`))?.[1] ?? "";
  const ids = [...decodeURIComponent(was).split(",").filter(Boolean), id].slice(-30);
  document.cookie = `${COOKIE}=${encodeURIComponent(ids.join(","))}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}

/** Notices from the office, under the header of the shop and the account. Each closes for good on this browser. */
export function CustomerNotices({ notices, className = "max-w-5xl" }: { notices: { id: string; message: string }[]; className?: string }) {
  const tr = useT();
  const [closed, setClosed] = useState<string[]>([]);
  const shown = notices.filter((n) => !closed.includes(n.id));
  if (!shown.length) return null;

  const close = (id: string) => {
    setClosed((c) => [...c, id]);
    rememberClosed(id);
  };

  return (
    <div className="no-print border-b border-amber-200 bg-amber-50">
      {shown.map((n) => (
        <div key={n.id} className={`mx-auto flex items-start gap-2.5 px-4 py-2.5 text-sm text-amber-950 ${className}`}>
          <Megaphone className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1 whitespace-pre-line">{n.message}</p>
          <button type="button" onClick={() => close(n.id)} aria-label={tr("Close")} className="-my-1 -mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-amber-700 hover:bg-amber-100">
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
