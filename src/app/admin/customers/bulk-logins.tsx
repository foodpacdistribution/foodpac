"use client";

import { useEffect, useState, useTransition } from "react";
import { createAllCustomerLogins } from "@/app/actions/customers";
import { FormError } from "@/components/client-ui";
import { useT } from "@/components/i18n";
import { btn, Field, inputCls, Spinner } from "@/components/ui";
import type { BulkLoginResult, BulkLoginSkip } from "@/lib/customer-account";

const REASON: Record<BulkLoginSkip["reason"], string> = {
  "no-email": "No email, or it doesn't look right",
  "email-used": "Email is already someone's login",
  "email-shared": "Several customers have this email",
};

/**
 * Gives every customer with an email (and no login yet) a portal login in one go, all with the
 * same starting password. Who gets one, and who's left out and why, is shown before anything is saved.
 */
export function BulkLoginsForm({ onClose }: { onClose: (message?: string) => void }) {
  const tr = useT();
  const [preview, setPreview] = useState<(BulkLoginResult & { emailOn: boolean }) | null>(null);
  const [password, setPassword] = useState("");
  const [emailThem, setEmailThem] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await createAllCustomerLogins("", false);
      if (!r.ok) return setError(r.error);
      setPreview(r.data!);
    });
  }, []);

  const create = () =>
    start(async () => {
      setError(null);
      const r = await createAllCustomerLogins(password, true, emailThem && !!preview?.emailOn);
      if (!r.ok) return setError(r.error);
      onClose(r.message);
    });

  if (!preview) return <div className="flex justify-center py-8">{error ? <FormError message={error} /> : <Spinner />}</div>;
  const n = preview.create.length;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        {tr("Each customer signs in with their own email and this starting password. The first time they sign in, they have to choose their own password before they can shop.")}
      </p>
      <div>
        <p className="mb-1.5 text-sm font-semibold text-slate-900">{tr(n === 1 ? "{n} customer gets a login" : "{n} customers get a login", { n })}</p>
        {n > 0 && (
          <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm">
            {preview.create.map((c) => (
              <li key={c.id} className="flex min-w-0 items-baseline gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate text-slate-900">{c.name}</span>
                <span className="min-w-0 truncate text-slate-500">{c.email}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {preview.skipped.length > 0 && (
        <details className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium text-amber-800">
            {tr("{n} customers left out: give them a login on their own page", { n: preview.skipped.length })}
          </summary>
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
            {preview.skipped.map((s) => (
              <li key={s.id} className="min-w-0">
                <span className="text-slate-900">{s.name}</span>
                <span className="text-slate-500"> · {s.email || "—"} · {tr(REASON[s.reason])}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {n > 0 && (
        <Field label={tr("Starting password")} hint={tr("At least 8 characters. Tell your customers what it is.")}>
          <input value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" spellCheck={false} className={inputCls} />
        </Field>
      )}
      {n > 0 &&
        (preview.emailOn ? (
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={emailThem} onChange={(e) => setEmailThem(e.target.checked)} className="mt-0.5" />
            <span>
              {tr("Email each customer their login and starting password")}
              <span className="block text-xs text-slate-500">{tr("In English and Chinese, with a Sign in button. The office gets a list of who was emailed.")}</span>
            </span>
          </label>
        ) : (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">{tr("Email isn't set up, so customers won't be emailed: tell them their login yourself.")}</p>
        ))}
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className={btn("secondary")} onClick={() => onClose()}>
          {tr("Cancel")}
        </button>
        {n > 0 && (
          <button type="button" className={btn("primary")} disabled={busy || password.length < 8} onClick={create}>
            {busy ? tr("Creating…") : tr(n === 1 ? "Create {n} login" : "Create {n} logins", { n })}
          </button>
        )}
      </div>
    </div>
  );
}
