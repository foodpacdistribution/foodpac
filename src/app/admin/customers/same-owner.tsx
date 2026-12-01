"use client";

import { Users } from "lucide-react";
import { useEffect, useState } from "react";
import { checkEmail } from "@/app/actions/customers";
import { useT } from "@/components/i18n";

type Shop = { code: string; name: string };
type Owner = { name: string; shops: Shop[] };
export type EmailUse = { owner: Owner | null; contactOf: Shop[] };

const list = (shops: Shop[]) => shops.map((s) => `${s.name} (${s.code})`).join(", ");

/** Who already uses this email (once typing pauses): the owner who signs in with it, and customers it's the contact email of. The server checks again on saving. */
export function useEmailUse(email: string, customerId: string | null): EmailUse | null {
  const typed = email.trim().toLowerCase();
  const [found, setFound] = useState<(EmailUse & { email: string }) | null>(null);
  useEffect(() => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return;
    let stale = false;
    const t = setTimeout(async () => {
      const r = await checkEmail(typed, customerId).catch(() => null);
      if (stale || !r?.ok || !r.data) return;
      setFound({ email: typed, owner: r.data.owner?.kind === "customer" ? r.data.owner : null, contactOf: r.data.contactOf });
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [typed, customerId]);
  return found?.email === typed ? found : null;
}

/** Nobody signs in with it, but other customers have it as their contact email. */
export function SameContact({ shops }: { shops: Shop[] }) {
  const tr = useT();
  return (
    <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
      <Users className="mt-0.5 size-4 shrink-0" />
      {tr("This email is already the contact email of {shops}. Check it isn't the same customer added twice.", { shops: list(shops) })}
    </p>
  );
}

/** "That's already Amy's login (Sushi A). Same owner?": adds this shop to it instead of refusing the email. */
export function SameOwner({ owner, checked, onChange }: { owner: Owner; checked: boolean; onChange: (on: boolean) => void }) {
  const tr = useT();
  return (
    <div className="rounded-lg bg-blue-50 px-3 py-2.5 text-sm text-blue-900">
      <p className="flex items-start gap-2">
        <Users className="mt-0.5 size-4 shrink-0" />
        {tr("This email is already {name}'s login, for {shops}.", { name: owner.name, shops: list(owner.shops) })}
      </p>
      <label className="mt-2 flex items-start gap-2 font-medium">
        <input type="checkbox" name="attach" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {tr("Same owner: add this shop to that login. They keep their password and choose the shop when they sign in.")}
      </label>
    </div>
  );
}
