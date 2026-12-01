"use client";

import { useState, useTransition } from "react";
import { optOutOfTexts } from "@/app/actions/shop";
import { useT } from "@/components/i18n";
import { Spinner } from "@/components/ui";

export function OptOutButton({ code }: { code: string }) {
  const tr = useT();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  if (result?.ok) return <p className="mt-5 font-medium text-leaf-800">{tr(result.text)}</p>;
  return (
    <div className="mt-5">
      <button
        type="button"
        disabled={pending}
        className="inline-flex h-11 items-center gap-2 rounded-full bg-leaf-800 px-5 font-semibold text-white disabled:opacity-60"
        onClick={() =>
          start(async () => {
            const r = await optOutOfTexts(code);
            setResult(r.ok ? { ok: true, text: r.message ?? "" } : { ok: false, text: r.error });
          })
        }
      >
        {pending && <Spinner className="size-4" />} {tr("Stop texts")}
      </button>
      {result && !result.ok && <p className="mt-3 text-sm text-red-600">{tr(result.text)}</p>}
    </div>
  );
}
