import "server-only";
import { and, asc, eq, lt, ne, sql } from "drizzle-orm";
import { shiftDate } from "./dates";
import type { DB } from "./db";
import { customers, salesOrders } from "./db/schema";
import { emailEnabled, officeEmail, sendEmail } from "./email";
import { aud } from "./money";
import { overdueReminder } from "./notify";
import { getSettings } from "./planning";
import { todayIn } from "./time";

// Account customers (invoice now, pay later) with invoices past their due date are reminded by
// email: when an invoice first falls overdue, then once a week while anything is still overdue.
// Switched on in Settings; runs every morning with the reorder reminders (api/cron/restock-reminders).

/** Days between reminders to the same customer. */
export const REMIND_EVERY_DAYS = 7;

/** Whether a customer reminded on `remindedOn` (or never) is due another reminder today. */
export const reminderDue = (remindedOn: string | null, today: string) => !remindedOn || shiftDate(remindedOn, REMIND_EVERY_DAYS) <= today;

/** Customers with overdue invoices today, most overdue first: what they owe overdue, and when they were last reminded. */
export async function customersOverdue(db: DB, today: string) {
  return db
    .select({
      id: customers.id,
      name: customers.name,
      remindedOn: customers.overdueRemindedOn,
      overdueCents: sql<number>`sum(${salesOrders.totalCents} - ${salesOrders.creditAppliedCents})::int`,
      invoices: sql<number>`count(*)::int`,
      oldestDue: sql<string>`min(${salesOrders.dueDate})::text`,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(
      and(
        eq(salesOrders.invoiceStatus, "final"),
        eq(salesOrders.paymentStatus, "unpaid"),
        ne(salesOrders.status, "cancelled"),
        ne(salesOrders.paymentMethod, "card"),
        lt(salesOrders.dueDate, today),
        eq(customers.active, true),
      ),
    )
    .groupBy(customers.id)
    .orderBy(asc(sql`min(${salesOrders.dueDate})`));
}

/**
 * This morning's overdue reminders. Each customer due one gets their statement; the office gets a
 * list of who was reminded and who couldn't be (no email address). Nothing while switched off.
 */
export async function sendOverdueReminders(db: DB) {
  const s = await getSettings(db);
  if (!s.overdueReminders || !emailEnabled()) return { sent: 0, due: 0 };
  const today = todayIn(s.timezone);
  const due = (await customersOverdue(db, today)).filter((c) => reminderDue(c.remindedOn, today));
  const sent: typeof due = [];
  const notSent: { name: string; reason: string }[] = [];
  for (const c of due) {
    const r = await overdueReminder(db, c.id, today);
    if (r.sent) {
      sent.push(c);
      await db.update(customers).set({ overdueRemindedOn: today }).where(eq(customers.id, c.id));
    } else notSent.push({ name: c.name, reason: r.reason });
  }
  const office = officeEmail();
  if (office && due.length) {
    const lines = [
      ...sent.map((c) => `${c.name}: ${aud(c.overdueCents)} overdue on ${c.invoices} invoice${c.invoices === 1 ? "" : "s"} (oldest due ${c.oldestDue})`),
      ...notSent.map((c) => `NOT SENT ${c.name}: ${c.reason}`),
    ];
    await sendEmail({
      to: office,
      subject: `Overdue reminders: ${sent.length} sent${notSent.length ? `, ${notSent.length} not sent` : ""}`,
      html: `<p>Payment reminders sent this morning:</p><ul>${lines.map((l) => `<li>${l.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]!)}</li>`).join("")}</ul>`,
      text: `Payment reminders sent this morning:\n\n${lines.join("\n")}`,
    });
  }
  return { sent: sent.length, due: due.length };
}
