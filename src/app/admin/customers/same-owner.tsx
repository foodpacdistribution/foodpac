"use client";

import { Users } from "lucide-react";
import { useEffect, useState } from "react";
import { checkLoginEmail } from "@/app/actions/customers";
import { useT } from "@/components/i18n";

type Owner = { name: string; shops: { code: string; name: string }[] };

/** The owner who already signs in with this email (once typing pauses), or null. The server checks again on saving. */
export function useEmailOwner(email: string, customerId: string | null): Owner | null {
  const typed = email.trim().toLowerCase();
  const [found, setFound] = useState<{ email: string; owner: Owner } | null>(null);
  useEffect(() => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return;
    let stale = false;
    const t = setTimeout(async () => {
      const r = await checkLoginEmail(typed, customerId).catch(() => null);
      if (!stale && r?.ok) setFound(r.data?.kind === "customer" ? { email: typed, owner: r.data } : null);
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [typed, customerId]);
  return found?.email === typed ? found.owner : null;
}

/** "That's already Amy's login (Sushi A). Same owner?": adds this shop to it instead of refusing the email. */
export function SameOwner({ owner, checked, onChange }: { owner: Owner; checked: boolean; onChange: (on: boolean) => void }) {
  const tr = useT();
  return (
    <div className="rounded-lg bg-blue-50 px-3 py-2.5 text-sm text-blue-900">
      <p className="flex items-start gap-2">
        <Users className="mt-0.5 size-4 shrink-0" />
        {tr("This email is already {name}'s login, for {shops}.", { name: owner.name, shops: owner.shops.map((s) => `${s.name} (${s.code})`).join(", ") })}
      </p>
      <label className="mt-2 flex items-start gap-2 font-medium">
        <input type="checkbox" name="attach" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {tr("Same owner: add this shop to that login. They keep their password and choose the shop when they sign in.")}
      </label>
    </div>
  );
}
