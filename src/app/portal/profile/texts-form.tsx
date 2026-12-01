"use client";

import { useState, useTransition } from "react";
import { setMyTexts } from "@/app/actions/shop";
import { useT } from "@/components/i18n";
import { Spinner } from "@/components/ui";

/** Offers and reorder reminders by text: the mobile they go to, and on or off. */
export function TextsForm({ on, mobile }: { on: boolean; mobile: string }) {
  const tr = useT();
  const [isOn, setIsOn] = useState(on);
  const [number, setNumber] = useState(mobile);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const save = (next: boolean) =>
    start(async () => {
      const r = await setMyTexts(next, number);
      if (r.ok) setIsOn(next);
      setNote({ ok: r.ok, text: r.ok ? (r.message ?? "") : r.error });
    });
  return (
    <div className="text-sm">
      <p className="text-leaf-900/60">{tr("Offers and a reminder when you're about due for your usual order. You can stop them any time.")}</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="block min-w-48 flex-1">
          <span className="mb-1.5 block text-xs font-semibold text-leaf-900/75">{tr("Mobile")}</span>
          <input value={number} onChange={(e) => setNumber(e.target.value)} type="tel" autoComplete="tel" placeholder="0412 345 678" className="h-11 w-full rounded-xl border border-leaf-950/15 bg-white px-3.5 text-sm focus:border-leaf-600 focus:ring-2 focus:ring-leaf-600/20 focus:outline-none" />
        </label>
        <button type="button" disabled={pending} onClick={() => save(true)} className="inline-flex h-11 items-center gap-2 rounded-md bg-leaf-800 px-5 font-semibold text-white disabled:opacity-60">
          {pending && <Spinner className="size-4" />} {tr(isOn ? "Save" : "Text me")}
        </button>
        {isOn && (
          <button type="button" disabled={pending} onClick={() => save(false)} className="inline-flex h-11 items-center rounded-md px-4 font-semibold text-leaf-950 ring-1 ring-leaf-950/20 ring-inset disabled:opacity-60">
            {tr("Stop texts")}
          </button>
        )}
      </div>
      {note && <p className={note.ok ? "mt-2 text-leaf-700" : "mt-2 text-red-600"}>{tr(note.text)}</p>}
    </div>
  );
}
