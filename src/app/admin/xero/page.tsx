import type { Metadata } from "next";
import { T } from "@/components/i18n";
import { PageHeader } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { XERO_BATCH, xeroBatches, xeroToFix, xeroWaiting } from "@/lib/xero";
import { XeroClient } from "./xero-client";
import { dateFormat } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Xero Export" };

export default async function XeroPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
  const range = { from: date(sp.from), to: date(sp.to) };
  const db = await getDb();
  const s = await getSettings(db);
  const [{ ready, blocked }, batches, toFix] = await Promise.all([xeroWaiting(db, range, s.timezone), xeroBatches(db), xeroToFix(db)]);
  const fmt = await dateFormat({ timeZone: s.timezone, dateStyle: "medium", timeStyle: "short" });
  return (
    <>
      <PageHeader title={<T>{"Xero Export"}</T>} subtitle={<T>{"Final invoices for Xero, as a file it can import. Each invoice goes over once. Payments aren't included: Xero matches those from the bank."}</T>} />
      <XeroClient
        ready={ready.map((r) => ({ id: r.id, number: r.number, contact: r.contact, issued: r.issued, due: r.due, gstCents: r.gstCents, totalCents: r.totalCents, creditCents: r.creditCents }))}
        blocked={blocked.map((r) => ({ id: r.id, number: r.number, contact: r.contact, totalCents: r.totalCents, reason: r.blocked! }))}
        batches={batches.map((b) => ({ key: b.at.toISOString(), when: fmt.format(b.at), invoices: b.invoices, totalCents: b.totalCents }))}
        toFix={toFix}
        range={{ from: range.from ?? "", to: range.to ?? "" }}
        today={todayIn(s.timezone)}
        batchSize={XERO_BATCH}
        account={s.xeroAccount}
      />
    </>
  );
}
