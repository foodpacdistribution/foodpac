import "server-only";
import { asc, eq, gt, sql } from "drizzle-orm";
import { siteInfo } from "@/app/(site)/site-info";
import { loginOf, loginsByShop } from "./customer-account";
import { prettyDate } from "./dates";
import type { DB } from "./db";
import { customers, customerStatements, salesOrders } from "./db/schema";
import { emailEnabled, esc, layout, note, officeEmail, rows, sendEmail, sendEmailResult, statementTable } from "./email";
import { accountStatement, openInvoice } from "./invoices";
import { aud } from "./money";
import { customerEmail, shopTag } from "./notify";
import { getSettings } from "./planning";
import { reportError } from "./report-error";
import { dueSql } from "./sale-payments";
import { emailSiteUrl } from "./site-url";
import { AGES, ageing } from "./statement-ageing";
import { statementPdf } from "./statement-pdf";
import { todayIn } from "./time";

// Statements of account: everything a customer still owes as of today, by email with a PDF. Staff
// send them from /admin/statements; switched on in Settings, they also go by themselves on the 1st
// of the month (api/cron/restock-reminders). Every one sent is kept in customer_statements.

const monthStart = (today: string) => `${today.slice(0, 7)}-01`;

/** Every customer with an open invoice, most overdue first, then by what they owe. */
export async function customersOwing(db: DB, today: string) {
  const overdue = sql<number>`coalesce(sum(${dueSql}) filter (where ${salesOrders.dueDate} < ${today}), 0)::int`;
  const owing = sql<number>`sum(${dueSql})::int`;
  const [found, logins, sent] = await Promise.all([
    db
      .select({
        id: customers.id,
        name: customers.name,
        code: customers.code,
        email: customers.email,
        active: customers.active,
        held: sql<boolean>`${customers.heldAt} is not null`,
        invoices: sql<number>`count(*)::int`,
        owingCents: owing,
        overdueCents: overdue,
        oldestDue: sql<string | null>`(min(${salesOrders.dueDate}) filter (where ${salesOrders.dueDate} < ${today}))::text`,
      })
      .from(salesOrders)
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(openInvoice())
      .groupBy(customers.id)
      .having(gt(sql`sum(${dueSql})`, 0))
      .orderBy(sql`${overdue} desc`, sql`${owing} desc`, asc(customers.name)),
    loginsByShop(db),
    db.select({ id: customerStatements.customerId, on: sql<string>`max(${customerStatements.sentOn})::text` }).from(customerStatements).groupBy(customerStatements.customerId),
  ]);
  const last = new Map(sent.map((s) => [s.id, s.on]));
  return found.map((c) => {
    const lastSent = last.get(c.id) ?? null;
    return { ...c, email: c.email || logins.get(c.id)?.email || null, lastSent, sentThisMonth: !!lastSent && lastSent >= monthStart(today) };
  });
}

/** What a customer's statement shows, as of today. Null when there's no such customer. */
export async function statementFor(db: DB, customerId: string, today: string) {
  const [[customer], s] = await Promise.all([db.select().from(customers).where(eq(customers.id, customerId)).limit(1), getSettings(db)]);
  if (!customer) return null;
  const st = await accountStatement(db, customerId, today, s.timezone);
  return { customer, today, ...st, ages: ageing(st.invoices, today), bankDetails: s.bankDetails, site: siteInfo(s) };
}

/** Emails a customer their statement, with the PDF, and records it. `by` is null for the automatic one. */
export async function sendStatement(db: DB, customerId: string, today: string, by: string | null): Promise<{ sent: true; to: string } | { sent: false; reason: string }> {
  const [st, to] = await Promise.all([statementFor(db, customerId, today), customerEmail(db, customerId)]);
  if (!st) return { sent: false, reason: "Customer not found." };
  if (!st.owingCents) return { sent: false, reason: "Nothing owing." };
  if (!to) return { sent: false, reason: "No email address" };
  const { customer, site, bankDetails, invoices } = st;
  const date = (d: string) => prettyDate(d, { day: "numeric", month: "short", year: "numeric" });
  const due = (d: string | null) => (d ? date(d) : "On receipt");
  const login = await loginOf(db, customerId);
  const replyTo = site.email || officeEmail();
  const reference = `${customer.code} or the invoice number`;
  const ages = AGES.filter((a) => st.ages[a.key]);

  // The email lists everything the PDF does, so it still goes without the file if that can't be made.
  let pdf: Buffer | null = null;
  try {
    pdf = await statementPdf(st);
  } catch (err) {
    console.error("[email] couldn't make the statement PDF:", err);
    await reportError(err, { area: "Statement PDF", detail: `${customer.code}'s statement was emailed without its PDF.` });
  }

  const n = `${invoices.length} unpaid invoice${invoices.length === 1 ? "" : "s"}`;
  const r = await sendEmailResult({
    to,
    ...(pdf ? { attachments: [{ filename: `Statement ${customer.code.replace(/[^\w.-]+/g, "-")} ${today}.pdf`, content: pdf }] } : {}),
    subject: `Statement of account: ${aud(st.owingCents)} owing${st.overdueCents ? `, ${aud(st.overdueCents)} overdue` : ""}${await shopTag(db, customerId)}`,
    html: layout({
      site,
      preview: `${n} as of ${date(today)}.`,
      heading: "Statement of account",
      body:
        `<p style="margin:0">Hi ${esc(customer.name)}, here is your account as of ${esc(date(today))}${pdf ? " (also attached as a PDF)" : ""}: ${n}, <strong>${aud(st.owingCents)}</strong> in all${st.overdueCents ? `, of which <strong style="color:#b42318">${aud(st.overdueCents)} is overdue</strong>` : ""}. If you've paid in the last few days, thank you, and please ignore those.</p>` +
        statementTable(
          invoices.map((i) => ({ number: esc(i.number), issued: esc(date(i.issued)), due: esc(due(i.dueDate)), amount: aud(i.totalCents), overdue: i.overdue, current: false })),
          aud(st.owingCents),
        ) +
        (st.overdueCents ? rows(ages.map((a) => [a.label, aud(st.ages[a.key])])) : "") +
        (bankDetails ? note(`<strong>How to pay</strong><br>${esc(bankDetails).replace(/\n/g, "<br>")}<br>Please use <strong>${esc(customer.code)}</strong> or the invoice number as the reference.`) : "") +
        `<p style="margin:16px 0 0;color:#5f7268">对账单：截至今天，您的账户共有 ${invoices.length} 张未付发票，合计 ${aud(st.owingCents)}${st.overdueCents ? `，其中 ${aud(st.overdueCents)} 已逾期` : ""}。如近日已付款，请忽略，谢谢。</p>`,
      ...(login ? { button: { label: "See your invoices", url: `${emailSiteUrl()}/portal/invoices` } } : {}),
      footer: "Questions about your account? Reply to this email.",
    }),
    text: [
      `Hi ${customer.name},`,
      "",
      `Your account as of ${date(today)}: ${n}, ${aud(st.owingCents)} in all${st.overdueCents ? `, of which ${aud(st.overdueCents)} is overdue` : ""}. If you've paid in the last few days, thank you, and please ignore those.`,
      "",
      ...invoices.map((i) => `${i.number}  ${date(i.issued)}  due ${due(i.dueDate)}${i.overdue ? " (overdue)" : ""}  ${aud(i.totalCents)}`),
      `Total owing ${aud(st.owingCents)}`,
      ...(bankDetails ? ["", "How to pay:", bankDetails, `Reference: ${reference}`] : []),
      "",
      `对账单：截至今天，您的账户共有 ${invoices.length} 张未付发票，合计 ${aud(st.owingCents)}${st.overdueCents ? `，其中 ${aud(st.overdueCents)} 已逾期` : ""}。如近日已付款，请忽略，谢谢。`,
    ].join("\n"),
    ...(replyTo ? { replyTo } : {}),
  });
  if (!r.ok) return { sent: false, reason: r.error };
  await db.insert(customerStatements).values({ customerId, sentOn: today, sentTo: to, owingCents: st.owingCents, overdueCents: st.overdueCents, createdBy: by });
  // It says what's overdue, so it counts as this week's reminder (lib/overdue).
  if (st.overdueCents) await db.update(customers).set({ overdueRemindedOn: today }).where(eq(customers.id, customerId));
  return { sent: true, to };
}

/** Resend takes two emails a second. */
const GAP_MS = 550;

/**
 * The statements that go by themselves on the 1st: every active customer who owes something and
 * hasn't been sent one this month. The office gets a list. Nothing on other days or while switched
 * off. After `until` (a time in ms) no more are started: those left are on the office's list.
 */
export async function sendMonthlyStatements(db: DB, opts: { today?: string; until?: number; gapMs?: number } = {}) {
  const s = await getSettings(db);
  const today = opts.today ?? todayIn(s.timezone);
  if (!s.monthlyStatements || !emailEnabled() || today !== monthStart(today)) return { sent: 0, due: 0 };
  const due = (await customersOwing(db, today)).filter((c) => c.active && !c.sentThisMonth);
  const sent: typeof due = [];
  const notSent: { name: string; reason: string }[] = [];
  for (const c of due) {
    if (opts.until && Date.now() > opts.until) {
      notSent.push({ name: c.name, reason: "ran out of time, send it from the Statements page" });
      continue;
    }
    const began = Date.now();
    // One that goes wrong doesn't stop the rest.
    const r = await sendStatement(db, c.id, today, null).catch(async (err) => {
      await reportError(err, { area: "Monthly statements", detail: c.code });
      return { sent: false as const, reason: "something went wrong" };
    });
    if (r.sent) sent.push(c);
    else notSent.push({ name: c.name, reason: r.reason });
    const wait = (opts.gapMs ?? GAP_MS) - (Date.now() - began);
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  }
  const office = officeEmail();
  if (office && due.length) {
    const lines = [
      ...notSent.map((c) => `NOT SENT ${c.name}: ${c.reason}`),
      ...sent.map((c) => `${c.name}: ${aud(c.owingCents)} owing${c.overdueCents ? `, ${aud(c.overdueCents)} overdue` : ""}`),
    ];
    const total = aud(sent.reduce((t, c) => t + c.owingCents, 0));
    await sendEmail({
      to: office,
      subject: `Monthly statements: ${sent.length} sent${notSent.length ? `, ${notSent.length} not sent` : ""}`,
      html: `<p>Statements sent this morning, ${total} owing in all:</p><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`,
      text: `Statements sent this morning, ${total} owing in all:\n\n${lines.join("\n")}`,
    });
  }
  return { sent: sent.length, due: due.length };
}
