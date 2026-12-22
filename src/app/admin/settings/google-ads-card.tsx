"use client";

import { Megaphone } from "lucide-react";
import { saveGoogleAds } from "@/app/actions/settings";
import { FormError, KeptForm, SubmitButton, useKeptForm } from "@/components/client-ui";
import { Badge, Card, CardHeader, Field, inputCls } from "@/components/ui";
import { useT } from "@/components/i18n";
import type { GoogleAdsLabels } from "@/lib/db/schema";

const KINDS = [
  { key: "signup", label: "Account opened", hint: "Counted when someone opens a trade account." },
  { key: "enquiry", label: "Enquiry sent", hint: "Counted when someone sends the contact form." },
  { key: "order", label: "Placed orders", hint: "Counted once per order, with its value before GST." },
] as const;

/** Google Ads conversion tracking: off until the conversion ID is filled in. */
export function GoogleAdsCard({ id, labels }: { id: string; labels: GoogleAdsLabels }) {
  const tr = useT();
  const [state, form] = useKeptForm(saveGoogleAds);
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Megaphone className="size-4 text-slate-400" /> {tr("Google Ads")}
            {id ? <Badge tone="green">{tr("On")}</Badge> : <Badge>{tr("Off")}</Badge>}
          </span>
        }
        subtitle={tr(
          "Tells Google Ads which ad clicks led to an account, an enquiry or an order. Only on the public shop, never for staff, and only measuring: no remarketing. In Google Ads open Goals → Conversions, open each conversion action, then Tag setup → Install the tag yourself, and paste the send_to value (AW-123456789/AbC-D_efG). Leave the ID empty to turn it off.",
        )}
      />
      <KeptForm form={form} className="grid gap-4 p-4 sm:grid-cols-2">
        <Field label={tr("Conversion ID")} hint={tr("Starts with AW-")} className="sm:col-span-2">
          <input name="googleAdsId" defaultValue={id} placeholder="AW-123456789" spellCheck={false} className={inputCls} />
        </Field>
        {KINDS.map((k) => (
          <Field key={k.key} label={tr(k.label)} hint={tr(k.hint)}>
            <input name={k.key} defaultValue={labels[k.key] ?? ""} placeholder="AbC-D_efG123" spellCheck={false} className={inputCls} />
          </Field>
        ))}
        <div className="sm:col-span-2">
          <FormError message={state && !state.ok ? state.error : null} />
          {state?.ok && <p className="text-sm text-emerald-700">{tr(state.message ?? "Saved")}</p>}
        </div>
        <SubmitButton className="sm:col-span-2 sm:w-fit">{tr("Save Google Ads")}</SubmitButton>
      </KeptForm>
    </Card>
  );
}
