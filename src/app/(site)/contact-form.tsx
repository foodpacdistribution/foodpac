"use client";

import { CheckCircle2 } from "lucide-react";
import { useEffect } from "react";
import { submitEnquiry } from "@/app/actions/enquiries";
import { trackConversion } from "./google-ads";
import { FormError, SubmitButton, KeptForm, useKeptForm } from "@/components/client-ui";
import { cx } from "@/components/ui";
import { Tx, useT } from "@/components/i18n";
import { SourceField } from "./source-field";

const input =
  "h-11 w-full rounded-md border border-leaf-950/20 bg-white px-3.5 text-sm text-leaf-950 placeholder:text-leaf-900/40 focus:border-leaf-600 focus:outline-none focus:ring-2 focus:ring-leaf-600/20";

function Label({ text, optional, children, className }: { text: string; optional?: boolean; children: React.ReactNode; className?: string }) {
  const tr = useT();
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-xs font-semibold text-leaf-900/80">
        {<Tx>{text}</Tx>} {optional && <span className="font-normal text-leaf-900/50">{tr("(optional)")}</span>}
      </span>
      {children}
    </label>
  );
}

/** `topic`: what the page it's on is about, put in front of the message so the office knows. */
export function ContactForm({ topic, placeholder }: { topic?: string; placeholder?: string }) {
  const tr = useT();
  const [state, form] = useKeptForm(submitEnquiry);
  const sent = !!state?.ok;
  useEffect(() => {
    if (sent) trackConversion("enquiry");
  }, [sent]);

  if (state?.ok) {
    return (
      <div className="flex animate-pop flex-col items-center justify-center rounded-lg bg-white p-10 ring-1 ring-leaf-950/10 text-center">
        <CheckCircle2 className="size-12 animate-check text-leaf-600" />
        <h3 className="mt-4 font-display text-2xl font-semibold">{tr("Thanks, we've got your message.")}</h3>
        <p className="mt-2 max-w-sm text-leaf-900/70">{tr("Someone from our team will be in touch within one business day.")}</p>
      </div>
    );
  }

  return (
    <KeptForm form={form} className="grid gap-4 rounded-lg bg-white p-6 ring-1 ring-leaf-950/10 sm:grid-cols-2 sm:p-8">
      <Label text={tr("Your name")}>
        <input name="name" required autoComplete="name" className={input} />
      </Label>
      <Label text={tr("Business name")} optional>
        <input name="business" autoComplete="organization" className={input} />
      </Label>
      <Label text={tr("Email")}>
        <input name="email" type="email" required autoComplete="email" className={input} />
      </Label>
      <Label text={tr("Phone")} optional>
        <input name="phone" type="tel" autoComplete="tel" className={input} />
      </Label>
      <Label text={tr("Suburb")} optional className="sm:col-span-2">
        <input name="suburb" autoComplete="address-level2" className={input} />
      </Label>
      <Label text={tr("How can we help?")} className="sm:col-span-2">
        <textarea
          name="message"
          required
          rows={4}
          placeholder={placeholder ?? tr("e.g. We're a café going through about 500 coffee cups and 200 takeaway boxes a week.")}
          className={cx(input, "h-auto py-3")}
        />
      </Label>
      <SourceField />
      {topic && <input type="hidden" name="topic" value={topic} />}
      {/* Hidden from people; bots that fill every field get ignored. */}
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] size-px opacity-0" />
      {state && !state.ok && (
        <div className="sm:col-span-2">
          <FormError message={state.error} />
        </div>
      )}
      <SubmitButton size="lg" pendingText={tr("Sending…")} className="rounded-md bg-leaf-800 hover:bg-leaf-900 sm:col-span-2">
        {tr("Send message")}</SubmitButton>
    </KeptForm>
  );
}
