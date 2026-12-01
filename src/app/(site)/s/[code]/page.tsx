import type { Metadata } from "next";
import { getDb } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { optOutByCode } from "@/lib/sms-campaigns";
import { OptOutButton } from "./opt-out-button";

export const metadata: Metadata = { title: "Text messages", robots: { index: false } };

/** Where the opt-out link in a text lands. Stopping takes a tap, since phones open links on their own to preview them. */
export default async function OptOutPage({ params }: { params: Promise<{ code: string }> }) {
  const [tr, { code }] = await Promise.all([getT(), params]);
  const m = await optOutByCode(await getDb(), code);
  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      <div className="rounded-3xl border border-leaf-950/10 bg-white p-6 sm:p-8">
        <h1 className="font-display text-2xl font-semibold tracking-tight">{tr("Text messages from Foodpac")}</h1>
        {!m ? (
          <p className="mt-3 text-leaf-900/70">{tr("This link isn't valid.")}</p>
        ) : m.done ? (
          <p className="mt-3 text-leaf-900/70">{tr("The number ending {end} doesn't get texts from us any more.", { end: m.phone.slice(-3) })}</p>
        ) : (
          <>
            <p className="mt-3 text-leaf-900/70">{tr("Stop offers and reminders by text to the number ending {end}?", { end: m.phone.slice(-3) })}</p>
            <OptOutButton code={code} />
          </>
        )}
      </div>
    </main>
  );
}
