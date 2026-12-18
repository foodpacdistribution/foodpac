import { CircleAlert, ScrollText, Users, Wallet, X } from "lucide-react";
import type { Metadata } from "next";
import { T } from "@/components/i18n";
import Link from "@/components/link";
import { btn, Card, EmptyState, PageHeader, Stat } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { emailEnabled } from "@/lib/email";
import { dateFormat, getT } from "@/lib/i18n/server";
import { dayAt } from "@/lib/invoices";
import { aud } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { customersOwing } from "@/lib/statements";
import { todayIn } from "@/lib/time";
import { StatementList, type StatementRow } from "./statement-list";

export const metadata: Metadata = { title: "Statements" };

/**
 * Every customer with unpaid invoices: what they owe, what's overdue and when they were last sent a
 * statement. Open the PDF, or tick customers and email them all. ?customer= shows just one.
 */
export default async function StatementsPage({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  await requireUser(STAFF);
  const { customer } = await searchParams;
  const db = await getDb();
  const s = await getSettings(db);
  const today = todayIn(s.timezone);
  const all = await customersOwing(db, today);
  const rows = customer ? all.filter((c) => c.id === customer) : all;
  const day = await dateFormat({ timeZone: s.timezone, day: "numeric", month: "short", year: "numeric" });
  const tr = await getT();
  const sum = (f: (c: (typeof rows)[number]) => number) => rows.reduce((t, c) => t + f(c), 0);

  return (
    <>
      <PageHeader
        title={<T>{"Statements"}</T>}
        subtitle={<T>{"Customers with unpaid invoices. Each statement lists them all as of today, with how to pay: open the PDF, or tick customers and email them together."}</T>}
      />
      {customer && (
        <Link href="/admin/statements" className={`${btn("ghost", "sm")} mb-3`}>
          <X className="size-3.5" /> <T>{"All customers"}</T>
        </Link>
      )}
      {!rows.length ? (
        <Card>
          <EmptyState icon={ScrollText} title="Nothing owing">
            {customer ? "This customer has no unpaid invoices." : "Customers show here when they have an unpaid invoice."}
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label={tr("Customers owing")} value={rows.length} icon={Users} />
            <Stat label={tr("Total owing")} value={aud(sum((c) => c.owingCents))} tone="amber" icon={Wallet} />
            <Stat label={tr("Overdue")} value={aud(sum((c) => c.overdueCents))} tone="red" icon={CircleAlert} />
          </div>
          <StatementList
            emailEnabled={emailEnabled()}
            automatic={s.monthlyStatements}
            rows={rows.map(
              (c): StatementRow => ({
                id: c.id,
                name: c.name,
                code: c.code,
                email: c.email,
                held: c.held,
                invoices: c.invoices,
                owingCents: c.owingCents,
                overdueCents: c.overdueCents,
                oldestDue: c.oldestDue ? day.format(dayAt(c.oldestDue)) : null,
                lastSent: c.lastSent ? day.format(dayAt(c.lastSent)) : null,
                sentThisMonth: c.sentThisMonth,
              }),
            )}
          />
        </>
      )}
    </>
  );
}
