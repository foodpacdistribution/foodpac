import { and, desc, eq, ne } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "@/components/link";
import { getCurrentCustomer } from "@/lib/auth/dal";
import { prettyDate } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { salesOrders } from "@/lib/db/schema";
import { amountDue, aud, isPartPaid, PAYMENT_METHOD_LABEL, PAYMENT_TERMS_LABEL } from "@/lib/money";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { PaymentPill, Pill } from "../badges";
import { CreditHistory } from "@/components/credit-history";
import { creditAccount, creditHistory } from "@/lib/credit";
import { money } from "@/lib/purchasing/labels";
import { T, Tx } from "@/components/i18n";
import { dateFormat } from "@/lib/i18n/server";
import { invoiceNo } from "@/lib/doc-numbers";
import { invoiceDay } from "@/lib/invoices";

export const metadata: Metadata = { title: "Invoices" };

export default async function InvoicesPage() {
  const viewer = await getCurrentCustomer();
  if (!viewer) return null;
  const { customer: c } = viewer;
  const db = await getDb();
  const s = await getSettings(db);
  const today = todayIn(s.timezone);
  const rows = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, c.id), ne(salesOrders.status, "cancelled")))
    .orderBy(desc(salesOrders.createdAt))
    .limit(200);
  const [credit, creditRows] = await Promise.all([creditAccount(db, c.id), creditHistory(db, c.id, 100)]);
  const fmt = await dateFormat({ timeZone: s.timezone, dateStyle: "medium" });
  // A back order isn't invoiced yet: nothing is owed on it until it's sent.
  const unpaid = rows.filter((r) => r.paymentStatus === "unpaid" && r.status !== "back_order");
  // Store credit used and payments received come off what's owed.
  const due = amountDue;
  const owing = unpaid.reduce((t, r) => t + due(r), 0);
  const overdue = unpaid.filter((r) => r.dueDate && r.dueDate < today);

  // A tax invoice shows its INV number and date; an order not invoiced yet, its SO number and order day.
  const docNo = (r: (typeof rows)[number]) => (r.invoiceStatus === "final" ? invoiceNo(r.number) : r.number);
  const docDay = (r: (typeof rows)[number]) => (r.invoiceStatus === "final" ? invoiceDay(r, s.timezone) : todayIn(s.timezone, r.createdAt));
  const statusPill = (r: (typeof rows)[number]) =>
    r.paymentStatus === "unpaid" && r.dueDate && r.dueDate < today ? (
      <Pill tone="red"><T>{"Overdue"}</T></Pill>
    ) : isPartPaid(r) ? (
      <Pill tone="amber"><T>{"Part paid"}</T></Pill>
    ) : (
      <PaymentPill s={r.paymentStatus} />
    );

  return (
    <>
      <h1 className="font-display text-2xl font-semibold tracking-tight"><T>{"Invoices & payments"}</T></h1>
      <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
        <Stat label={<T>{"Owing"}</T>} value={aud(owing)} hint={`${unpaid.length} unpaid invoice${unpaid.length === 1 ? "" : "s"}`} />
        <Stat label={<T>{"Overdue"}</T>} value={aud(overdue.reduce((t, r) => t + due(r), 0))} hint={overdue.length ? `${overdue.length} past due` : "Nothing overdue"} warn={overdue.length > 0} />
        <Stat
          label={<T>{"Account terms"}</T>}
          value={<T>{PAYMENT_TERMS_LABEL[c.paymentTerms]}</T>}
          hint={c.creditLimitCents !== null ? `Credit available ${aud(Math.max(0, c.creditLimitCents - owing))}` : "No credit limit set"}
        />
      </div>
      {(credit.balance > 0 || creditRows.length > 0) && (
        <section className="mt-5 overflow-hidden rounded-2xl bg-white/70 ring-1 ring-leaf-950/8">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
            <h2 className="font-display text-lg font-semibold"><T>{"Store credit"}</T></h2>
            <p className="text-sm text-leaf-900/70">
              <T vars={{ amount: money(credit.balance) }}>{"{amount} available"}</T> · <T>{"Use it at checkout on your next order."}</T>
            </p>
          </div>
          <CreditHistory staff={false} rows={creditRows.map((t) => ({ ...t, by: null, when: fmt.format(t.createdAt) }))} />
        </section>
      )}
      {/* Phones: one row per invoice, with the amount and status in view (the table needs sideways scrolling). */}
      <ul className="mt-5 divide-y divide-leaf-950/8 overflow-hidden rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 sm:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/portal/orders/${r.id}/invoice`} className="flex items-start justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <span className="block font-semibold text-leaf-700">{docNo(r)}</span>
                <span className="block text-xs text-leaf-900/55">
                  <Tx>{prettyDate(docDay(r), { day: "numeric", month: "short", year: "numeric" })}</Tx>
                  {r.invoiceStatus === "proforma" && <> · <T>{r.status === "back_order" ? "Waiting for delivery" : "Not confirmed yet"}</T></>}
                </span>
                {r.dueDate && r.paymentStatus === "unpaid" && (
                  <span className="block text-xs text-leaf-900/55">
                    <T>{"Due"}</T> <Tx>{prettyDate(r.dueDate, { day: "numeric", month: "short", year: "numeric" })}</Tx>
                  </span>
                )}
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-semibold tabular-nums">{aud(r.totalCents)}</span>
                {isPartPaid(r) && (
                  <span className="block text-xs text-leaf-900/55">
                    <T vars={{ amount: aud(due(r)) }}>{"{amount} to pay"}</T>
                  </span>
                )}
                <span className="mt-1 block">{statusPill(r)}</span>
              </span>
            </Link>
          </li>
        ))}
        {!rows.length && <li className="px-4 py-10 text-center text-sm text-leaf-900/50"><T>{"No invoices yet."}</T></li>}
      </ul>
      <div className="mt-5 hidden overflow-x-auto rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 sm:block">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="bg-leaf-50/60 text-left text-xs text-leaf-900/60">
            <tr>
              <th className="px-4 py-2.5 font-medium"><T>{"Invoice"}</T></th>
              <th className="px-2 py-2.5 font-medium"><T>{"Method"}</T></th>
              <th className="px-2 py-2.5 font-medium"><T>{"Due"}</T></th>
              <th className="px-2 py-2.5 font-medium"><T>{"Status"}</T></th>
              <th className="px-4 py-2.5 text-right font-medium"><T>{"Total"}</T></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-leaf-950/5">
                <td className="px-4 py-3">
                  <Link href={`/portal/orders/${r.id}/invoice`} className="font-semibold text-leaf-700 hover:underline">
                    {docNo(r)}
                  </Link>
                  <span className="block text-xs text-leaf-900/50">
                    {<Tx>{prettyDate(docDay(r))}</Tx>}
                    {r.invoiceStatus === "proforma" && <>{" · "}<T>{r.status === "back_order" ? "Waiting for delivery" : "Not confirmed yet"}</T></>}
                  </span>
                </td>
                <td className="px-2 py-3 text-leaf-900/70"><Tx>{PAYMENT_METHOD_LABEL[r.paymentMethod]}</Tx></td>
                <td className="px-2 py-3 text-leaf-900/70">{r.dueDate ? <Tx>{prettyDate(r.dueDate)}</Tx> : "—"}</td>
                <td className="px-2 py-3">
                  {statusPill(r)}
                </td>
                <td className="px-4 py-3 text-right font-medium tabular-nums">
                  {aud(r.totalCents)}
                  {isPartPaid(r) && (
                    <span className="block text-xs font-normal text-leaf-900/55">
                      <T vars={{ amount: aud(due(r)) }}>{"{amount} to pay"}</T>
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-leaf-900/50">
                  <T>{"No invoices yet."}</T></td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Stat({ label, value, hint, warn }: { label: React.ReactNode; value: React.ReactNode; hint: React.ReactNode; warn?: boolean }) {
  return (
    <div className="rounded-2xl bg-white/70 ring-1 ring-leaf-950/8 p-4">
      <p className="text-xs font-medium text-leaf-900/55">{<Tx>{label}</Tx>}</p>
      <p className={`mt-1 font-display text-xl font-semibold tabular-nums ${warn ? "text-red-700" : ""}`}>{value}</p>
      <p className="mt-0.5 text-xs text-leaf-900/55">{<Tx>{hint}</Tx>}</p>
    </div>
  );
}
