import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { type DB, getDb } from "./db";
import { customers, favourites, quoteItems, quotes, salesOrderItems, salesOrders } from "./db/schema";
import { prettyDate } from "./dates";
import { asSold } from "./stock-units";
import { esc, itemTable, layout, mailto, note, officeEmail, rows, sendEmail, sendEmailBatch, sendEmailResult, statementTable } from "./email";
import { loginOf, shopsOf } from "./customer-account";
import { accountStatement, dayAt, invoiceDay } from "./invoices";
import { invoiceNo } from "./doc-numbers";
import { invoicePdf } from "./invoice-pdf";
import { reportError } from "./report-error";
import { amountDue, aud, DELIVERY_STATE, PAYMENT_METHOD_LABEL } from "./money";
import { shippingOf } from "./delivery-state";
import { getSettings } from "./planning";
import { SITE, siteInfo } from "@/app/(site)/site-info";
import { emailSiteUrl } from "./site-url";
import { formatMinutesClock, todayIn } from "./time";

type SoldItem = Parameters<typeof asSold>[0] & { name: string; sku: string; packSize: string; lineCents: number };

/** "2 carton (16 packet)" for a line ordered by the carton, otherwise just the number. */
const soldQty = (it: SoldItem) => {
  const sold = asSold(it);
  return sold.units === null ? String(sold.qty) : `${sold.qty} carton (${sold.units} ${sold.packUnit})`;
};

/** An order line for the email table: cartons at the carton price for lines ordered by the carton. */
const emailLine = (it: SoldItem) => {
  const sold = asSold(it);
  return {
    name: it.name,
    detail: [it.sku, it.packSize, sold.units !== null && `by the carton, ${sold.units} ${sold.packUnit}`].filter(Boolean).join(" · "),
    qty: sold.qty,
    price: sold.units === null ? aud(sold.priceCents) : `${aud(sold.priceCents)} / ctn`,
    total: aud(it.lineCents),
  };
};

// The emails the app sends, each built from the database at the moment it goes out.
// All are called after the response (next/server `after`), so they never slow a page down,
// except the invoice email: staff press "Email invoice" and need to know it went.

/**
 * The business details set in the back office, for email footers. Only a footer: if the database
 * can't answer, the email still goes with the built-in details rather than not at all.
 */
const business = async () => {
  try {
    return siteInfo(await getSettings(await getDb()));
  } catch (err) {
    console.warn("[email] couldn't read business details, using the defaults:", (err as Error).message);
    return SITE;
  }
};

/** The address a customer's emails go to: the business email, else their portal login. */
export async function customerEmail(db: DB, customerId: string) {
  const [c] = await db.select({ email: customers.email }).from(customers).where(eq(customers.id, customerId)).limit(1);
  if (c?.email) return c.email;
  return (await loginOf(db, customerId))?.email ?? null;
}

/** For an owner of several shops, which one an email is about: " · Sushi A (C1001)", for the subject. Empty for everyone else. */
export async function shopTag(db: DB, customerId: string | null) {
  const login = customerId ? await loginOf(db, customerId) : undefined;
  const shops = login ? await shopsOf(db, login.id) : [];
  const at = shops.length > 1 ? shops.find((s) => s.id === customerId) : undefined;
  return at ? ` · ${at.name} (${at.code})` : "";
}

/** What a promotion code took off, under the subtotal; nothing without one. */
const promoRow = (so: { discountCents: number; promoCode: string | null }): [string, string][] =>
  so.discountCents ? [[`Promo code ${so.promoCode ?? ""}`.trim(), `−${aud(so.discountCents)}`]] : [];

/**
 * A shop order is confirmed (placed on account / bank transfer, card payment received, or
 * accepted by staff): the customer gets their confirmation (the invoice is emailed separately, by staff), and with
 * `office` the office hears too. No delivery day in them: the office may still move it, and the
 * customer's order page always shows the day it's on.
 */
export async function orderConfirmed(salesOrderId: string, opts: { office: boolean; awaitingPayment?: boolean }) {
  const db = await getDb();
  const [row] = await db
    .select({ so: salesOrders, buyer: customers })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(eq(salesOrders.id, salesOrderId))
    .limit(1);
  if (!row) return;
  const { so, buyer } = row;
  const customer = buyer.name;
  const [items, s, to] = await Promise.all([
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)).orderBy(asc(salesOrderItems.sku)),
    getSettings(db),
    customerEmail(db, so.customerId),
  ]);
  const base = emailSiteUrl();
  // The time of day they asked for stays (the day itself can move).
  const window = so.windowStartMin !== null || so.windowEndMin !== null ? `${formatMinutesClock(so.windowStartMin)}–${formatMinutesClock(so.windowEndMin)}` : "";
  const lines =
    itemTable(items.map(emailLine)) +
    rows([
      ["Subtotal (ex GST)", aud(so.subtotalCents)],
      ...promoRow(so),
      [so.pickup ? "Pickup" : "Delivery", so.deliveryFeeCents ? aud(so.deliveryFeeCents) : "Free"],
      ["GST", aud(so.gstCents)],
      ["Total", `<strong style="font-size:16px">${aud(so.totalCents)}</strong>`],
      ...(so.creditAppliedCents ? ([["Paid with store credit", `−${aud(so.creditAppliedCents)}`], ["Amount due", aud(so.totalCents - so.creditAppliedCents)]] as [string, string][]) : []),
    ]);
  const summary = rows([
    ["Order", `<strong>${esc(so.number)}</strong>`],
    // A pickup: where to collect it and when we're open, and who's collecting.
    ...(so.pickup
      ? ([
          ["Pick up from", `${esc(so.address)}<br>Open ${esc(siteInfo(s).hours)}`],
          ["Collected by", esc(so.recipient)],
        ] as [string, string][])
      : ([["Deliver to", `${esc(so.recipient)}<br>${esc(so.address)}`]] as [string, string][])),
    ...(window ? ([["Delivery time", esc(window)]] as [string, string][]) : []),
    ["Payment", esc(PAYMENT_METHOD_LABEL[so.paymentMethod])],
  ]);
  const text = [
    `Order ${so.number}`,
    so.pickup ? `Pick up from: ${so.address} (open ${siteInfo(s).hours}), collected by ${so.recipient}` : `Deliver to: ${so.recipient}, ${so.address}`,
    ...(window ? [`Delivery time: ${window}`] : []),
    ...items.map((it) => `${soldQty(it)} × ${it.name} (${it.sku}) ${aud(it.lineCents)}`),
    ...promoRow(so).map((r) => r.join(" ")),
    `Total ${aud(so.totalCents)} incl. GST`,
  ].join("\n");

  if (to) {
    const bank = so.paymentMethod === "bank_transfer" && so.paymentStatus !== "paid" && s.bankDetails;
    // A customer who must pay first: the order goes ahead once their transfer is in.
    const waiting = !!opts.awaitingPayment;
    // No invoice with it: staff email the tax invoice themselves once the goods have gone out and it's right.
    await sendEmail({
      to,
      subject: `Order ${so.number} ${waiting ? "received: awaiting payment" : "confirmed"}${await shopTag(db, so.customerId)}`,
      html: layout({
        site: siteInfo(s),
        preview: `${so.number} · ${aud(so.totalCents)}`,
        heading: waiting ? "Thanks, we've got your order" : "Thanks, your order is confirmed",
        body: `<p style="margin:0">${
          waiting
            ? so.pickup
              ? "We've got your order. Please pay by bank transfer: we'll confirm it and get it ready for you to collect as soon as the payment is in."
              : "We've got your order. Please pay by bank transfer: we'll confirm it and book the delivery as soon as the payment is in."
            : so.pickup
              ? "We've got your order and we'll get it ready for you to collect from our warehouse. Please bring your order number."
              : "We've got your order and it's booked in for delivery. We'll let you know when it's on its way."
        }</p>${summary}${lines}${
          bank ? note(`<strong>Paying by bank transfer</strong><br>${esc(bank).replace(/\n/g, "<br>")}<br>Please use <strong>${esc(so.number)}</strong> as the reference.`) : ""
        }`,
        button: { label: so.pickup ? "View your order" : "Track your order", url: `${base}/portal/orders/${so.id}` },
      }),
      text: `${waiting ? "Thanks, we've got your order. Please pay by bank transfer: we'll confirm it once the payment is in." : "Thanks, your order is confirmed."}\n\n${text}\n\nTrack it: ${base}/portal/orders/${so.id}`,
    });
  }
  const office = officeEmail();
  if (opts.office && office) {
    await sendEmail({
      to: office,
      subject: `New ${so.pickup ? "pickup " : ""}order ${so.number} · ${customer} · ${aud(so.totalCents)}${opts.awaitingPayment ? " (awaiting payment)" : ""}`,
      html: layout({
        site: siteInfo(s),
        preview: `${so.number} · ${customer} · ${aud(so.totalCents)}`,
        heading: `New ${so.pickup ? "pickup " : ""}order from ${customer}`,
        body: `${opts.awaitingPayment ? `<p style="margin:0 0 8px">${esc(customer)} must pay first: record their bank transfer on the order and it's confirmed and sent for delivery.</p>` : ""}${summary}${lines}`,
        button: { label: "Open in the back office", url: `${base}/admin/sales/${so.id}` },
      }),
      text: `New order from ${customer}\n\n${text}\n\n${base}/admin/sales/${so.id}`,
      ...(to ? { replyTo: to } : {}),
    });
  }
}

/**
 * A customer changed their own order (on the day they placed it): the office hears what changed,
 * in case it's already been picked or printed. The order page in the back office shows it too.
 */
export async function orderChangedByCustomer(salesOrderId: string, detail: string | null) {
  const office = officeEmail();
  if (!office) return;
  const db = await getDb();
  const [row] = await db
    .select({ so: salesOrders, buyer: customers })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(eq(salesOrders.id, salesOrderId))
    .limit(1);
  if (!row) return;
  const { so, buyer } = row;
  const [items, s, to] = await Promise.all([
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)).orderBy(asc(salesOrderItems.sku)),
    getSettings(db),
    customerEmail(db, so.customerId),
  ]);
  const base = emailSiteUrl();
  const changes = (detail ?? "").split(" · ").filter(Boolean);
  await sendEmail({
    to: office,
    subject: `Order ${so.number} changed by ${buyer.name} · now ${aud(so.totalCents)}`,
    html: layout({
      site: siteInfo(s),
      preview: `${so.number} · ${changes.join(", ")}`,
      heading: `${buyer.name} changed order ${so.number}`,
      body: `${changes.length ? `<ul style="margin:0 0 12px;padding-left:18px">${changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}${itemTable(items.map(emailLine))}${rows([["Total", `<strong style="font-size:16px">${aud(so.totalCents)}</strong>`]])}`,
      button: { label: "Open in the back office", url: `${base}/admin/sales/${so.id}` },
    }),
    text: `${buyer.name} changed order ${so.number}\n\n${changes.join("\n")}\n\n${items.map((it) => `${soldQty(it)} × ${it.name} (${it.sku}) ${aud(it.lineCents)}`).join("\n")}\nTotal ${aud(so.totalCents)}\n\n${base}/admin/sales/${so.id}`,
    ...(to ? { replyTo: to } : {}),
  });
}

/** Someone used the website's contact form. Replying to the email answers them directly. */
export async function enquiryReceived(e: { name: string; email: string; message: string; business: string | null; phone: string | null; suburb: string | null; source?: string | null }) {
  const office = officeEmail();
  if (!office) return;
  const base = emailSiteUrl();
  await sendEmail({
    to: office,
    replyTo: e.email,
    subject: `Website enquiry from ${e.name}${e.business ? ` (${e.business})` : ""}`,
    html: layout({
        site: await business(),
      preview: e.message.slice(0, 120),
      heading: "New website enquiry",
      body: `${rows([
        ["Name", esc(e.name)],
        ["Business", esc(e.business ?? "—")],
        ["Email", mailto(e.email)],
        ["Phone", esc(e.phone ?? "—")],
        ["Suburb", esc(e.suburb ?? "—")],
        ...(e.source ? [["Came from", esc(e.source)] as [string, string]] : []),
      ])}${note(esc(e.message).replace(/\n/g, "<br>"))}`,
      button: { label: "Open enquiries", url: `${base}/admin/enquiries` },
      footer: "Reply to this email to answer them directly.",
    }),
    text: `New website enquiry\n\n${e.name}${e.business ? `, ${e.business}` : ""}\n${e.email}${e.phone ? ` · ${e.phone}` : ""}${e.suburb ? ` · ${e.suburb}` : ""}\n\n${e.message}`,
  });
}

/** A business opened a trade account on the website and is waiting to be approved. */
export async function accountRequested(c: { id: string; name: string; contact: string; email: string; phone: string | null; address: string | null; abn: string | null; source?: string | null }) {
  const office = officeEmail();
  if (!office) return;
  const base = emailSiteUrl();
  await sendEmail({
    to: office,
    replyTo: c.email,
    subject: `New trade account to approve: ${c.name}`,
    html: layout({
        site: await business(),
      preview: `${c.name} · ${c.contact} · ${c.email}`,
      heading: "A new business wants to order",
      body: `${rows([
        ["Business", esc(c.name)],
        ["ABN", esc(c.abn ?? "—")],
        ["Contact", esc(c.contact)],
        ["Email", mailto(c.email)],
        ["Phone", esc(c.phone ?? "—")],
        ["Address", esc(c.address ?? "—")],
        ...(c.source ? [["Came from", esc(c.source)] as [string, string]] : []),
      ])}<p style="margin:12px 0 0">Approve the account (and set their price list) so they can see prices and order.</p>`,
      button: { label: "Review the customer", url: `${base}/admin/customers/${c.id}` },
    }),
    text: `New trade account to approve: ${c.name}\n${c.abn ? `ABN ${c.abn}\n` : ""}${c.contact} · ${c.email}${c.phone ? ` · ${c.phone}` : ""}\n\n${base}/admin/customers/${c.id}`,
  });
}

/** The customer's code on its own panel, with how to sign in with it (values escaped here). */
/** How they sign in, in both languages; the code only works once the password is their own (see findLogin). */
const codeSignIn = (l: CodeLogin, email: string): [string, string] =>
  l.startingPassword
    ? [`Sign in with your email (${email}) first and choose your own password. After that you can use this code too.`, "请先用邮箱登录并设置自己的密码，之后即可用此编号登录。"]
    : [`Sign in with this code or your email (${email}), and your password.`, "可用此编号或邮箱登录，使用您的密码。"];

type CodeLogin = { email: string; startingPassword: boolean };

/** The customer's portal login, for telling them how to sign in. */
async function codeLogin(db: DB, customerId: string): Promise<CodeLogin | undefined> {
  const l = await loginOf(db, customerId);
  return l && { email: l.email, startingPassword: l.mustChangePassword };
}

const codePanel = (code: string, login: CodeLogin | undefined) =>
  note(
    `Your customer code · 您的客户编号<br><strong style="font-size:24px;letter-spacing:.04em">${esc(code)}</strong><br>${
      login ? `${codeSignIn(login, esc(login.email)).join("<br>")}<br>` : ""
    }The code stays with the shop. Please quote it whenever you contact us. 编号跟随店铺，联系我们时请提供。`,
  );

const codeText = (code: string, login: CodeLogin | undefined) =>
  `Your customer code 您的客户编号: ${code}\n${
    login ? `${codeSignIn(login, login.email).join(" ")}\n` : ""
  }The code stays with the shop. Please quote it whenever you contact us. 编号跟随店铺，联系我们时请提供。`;

/**
 * A customer's account has been opened (they signed up, or the office added them): their customer
 * code and how to sign in. Goes to the login's email, else the business's. `pending`: still to be approved.
 */
export async function accountOpened(customerId: string, opts: { pending: boolean }) {
  const db = await getDb();
  const [c] = await db.select({ code: customers.code, name: customers.name, email: customers.email }).from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!c) return;
  const login = await codeLogin(db, customerId);
  const to = login?.email ?? c.email;
  if (!to) return;
  const url = `${emailSiteUrl()}/login`;
  const next = opts.pending
    ? "We're checking your details and will email you again once you can see your prices and order. 我们正在审核您的资料，通过后会再发邮件通知您。"
    : login
      ? "Your account is open: sign in to see your prices and order online. 您的账户已开通，登录后即可查看价格并下单。"
      : "Your account is open. 您的账户已开通。";
  await sendEmail({
    to,
    subject: `Your Foodpac customer code: ${c.code} · 您的客户编号 ${c.code}`,
    html: layout({
      site: await business(),
      preview: `Your customer code is ${c.code}.`,
      heading: `Welcome, ${c.name}`,
      body: `<p style="margin:0">Thank you for opening an account with Foodpac. ${next}</p>${codePanel(c.code, login)}`,
      ...(login ? { button: { label: "Sign in", url } } : {}),
    }),
    text: `Welcome, ${c.name}.\n\nThank you for opening an account with Foodpac. ${next}\n\n${codeText(c.code, login)}${login ? `\n\nSign in: ${url}` : ""}`,
  });
}

/** The office gave the customer a different code: the old one no longer signs them in. */
export async function customerCodeChanged(customerId: string, oldCode: string, opts: { newPassword?: boolean } = {}) {
  const db = await getDb();
  const [c] = await db.select({ code: customers.code, name: customers.name, email: customers.email }).from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!c || c.code === oldCode) return;
  const login = await codeLogin(db, customerId);
  const to = login?.email ?? c.email;
  if (!to) return;
  // With a new password set at the same time, the old one isn't theirs any more.
  const [same, sameZh] = opts.newPassword ? ["Foodpac has also set you a new password: ask us for it if you don't have it. Your prices are the same.", "我们也为您设置了新密码，如未收到请联系我们。价格不变。"] : ["Your password and prices are the same.", "密码和价格不变。"];
  await sendEmail({
    to,
    subject: `Your new Foodpac customer code: ${c.code} · 您的新客户编号 ${c.code}`,
    html: layout({
      site: await business(),
      preview: `${c.code} replaces ${oldCode}.`,
      heading: "Your customer code has changed",
      body: `<p style="margin:0">Hi ${esc(c.name)}, your customer code is now <strong>${esc(c.code)}</strong> instead of ${esc(oldCode)}. ${same} 您的客户编号已由 ${esc(oldCode)} 改为 <strong>${esc(c.code)}</strong>。${sameZh}</p>${codePanel(c.code, login)}`,
    }),
    text: `Hi ${c.name}, your customer code is now ${c.code} instead of ${oldCode}. ${same} 您的客户编号已由 ${oldCode} 改为 ${c.code}。${sameZh}\n\n${codeText(c.code, login)}`,
  });
}

/** Staff approved a customer's account: prices and ordering are now open to them. */
export async function accountApproved(customerId: string) {
  const db = await getDb();
  const [c] = await db
    .select({ code: customers.code, name: customers.name, min: customers.firstOrderMinCents, off: customers.firstOrderOffCents, used: customers.firstOrderOfferOrderId })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  const to = c && (await customerEmail(db, customerId));
  if (!c || !to) return;
  const base = emailSiteUrl();
  const login = await codeLogin(db, customerId);
  // A first-order offer from the salesperson who signed them up.
  const offer = c.off && c.min !== null && !c.used ? `Your first order comes with $${(c.off / 100).toFixed(2)} off when it's $${(c.min / 100).toFixed(2)} or more (before GST).` : "";
  // Products the salesperson put on their list: the email takes them straight there.
  const [{ n: listed }] = await db.select({ n: sql<number>`count(*)::int` }).from(favourites).where(eq(favourites.customerId, customerId));
  const list = listed > 0 ? `We've put ${listed === 1 ? "1 product" : `${listed} products`} on your list at your prices. Sign in, check the quantities and order them in one go.` : "";
  const url = list ? `${base}/portal/list` : `${base}/products`;
  await sendEmail({
    to,
    subject: `Your Foodpac trade account is ready${await shopTag(db, customerId)}`,
    html: layout({
        site: await business(),
      preview: list || "Your prices and online ordering are now open.",
      heading: `Welcome aboard, ${c.name}`,
      body: `<p style="margin:0">Your trade account is approved. ${login ? "Sign in to see your prices, order online and choose your delivery day." : "You can order from us any time."}</p>${codePanel(c.code, login)}${list ? `<p style="margin:12px 0 0">${list}</p>` : ""}${offer ? `<p style="margin:12px 0 0"><strong>${offer}</strong></p>` : ""}`,
      ...(login ? { button: { label: list ? "See your list" : "Start ordering", url } } : {}),
    }),
    text: `Welcome aboard, ${c.name}.\n\nYour trade account is approved. ${login ? `Sign in to see your prices and order online: ${url}` : "You can order from us any time."}\n\n${codeText(c.code, login)}${list ? `\n\n${list}` : ""}${offer ? `\n\n${offer}` : ""}`,
  });
}

/**
 * A payment reminder for an account customer with overdue invoices: their open invoices (overdue
 * ones marked), what's overdue and how to pay. Replies go to the business email.
 */
export async function overdueReminder(db: DB, customerId: string, today: string): Promise<{ sent: true } | { sent: false; reason: string }> {
  const [[c], s, to] = await Promise.all([
    db.select({ name: customers.name }).from(customers).where(eq(customers.id, customerId)).limit(1),
    getSettings(db),
    customerEmail(db, customerId),
  ]);
  if (!c) return { sent: false, reason: "Customer not found." };
  if (!to) return { sent: false, reason: "no email address" };
  const st = await accountStatement(db, customerId, today, s.timezone);
  if (!st.overdueCents) return { sent: false, reason: "nothing overdue" };
  const site = siteInfo(s);
  const replyTo = site.email || officeEmail();
  const day = (d: Date) => new Intl.DateTimeFormat("en-AU", { timeZone: s.timezone, day: "numeric", month: "short", year: "numeric" }).format(d);
  const due = (d: string | null) => (d ? prettyDate(d, { day: "numeric", month: "short", year: "numeric" }) : "On receipt");
  const overdue = st.invoices.filter((r) => r.overdue);
  const refs = overdue.map((r) => r.number).join(", ");
  const table = statementTable(
    st.invoices.map((r) => ({ number: esc(r.number), issued: esc(day(dayAt(r.issued))), due: esc(due(r.dueDate)), amount: aud(r.totalCents), overdue: r.overdue, current: false })),
    aud(st.owingCents),
  );
  const bank = s.bankDetails ? note(`<strong>How to pay</strong><br>${esc(s.bankDetails).replace(/\n/g, "<br>")}<br>Please use the invoice number${overdue.length > 1 ? "s" : ""} (<strong>${esc(refs)}</strong>) as the reference.`) : "";
  const r = await sendEmailResult({
    to,
    subject: `Payment reminder: ${aud(st.overdueCents)} overdue${await shopTag(db, customerId)}`,
    html: layout({
      site,
      preview: `${aud(st.overdueCents)} is past its due date on your account.`,
      heading: "Payment reminder",
      body:
        `<p style="margin:0">Hi ${esc(c.name)}, ${overdue.length === 1 ? "an invoice on your account is" : `${overdue.length} invoices on your account are`} past the due date: <strong style="color:#b42318">${aud(st.overdueCents)} overdue</strong>. If you've already paid, thank you, and please ignore this email.</p>` +
        table +
        bank +
        `<p style="margin:16px 0 0;color:#5f7268">付款提醒：您的账户有 ${aud(st.overdueCents)} 已过付款期限。如已付款，请忽略此邮件，谢谢。</p>`,
      button: { label: "See your invoices", url: `${emailSiteUrl()}/portal/invoices` },
      footer: "Questions about your account? Reply to this email.",
    }),
    text: [
      `Hi ${c.name},`,
      "",
      `${aud(st.overdueCents)} on your account is past the due date. If you've already paid, thank you, and please ignore this email.`,
      "",
      ...st.invoices.map((i) => `${i.number}  due ${due(i.dueDate)}${i.overdue ? " (overdue)" : ""}  ${aud(i.totalCents)}`),
      `Total owing ${aud(st.owingCents)}`,
      ...(s.bankDetails ? ["", "How to pay:", s.bankDetails, `Reference: ${refs}`] : []),
      "",
      `付款提醒：您的账户有 ${aud(st.overdueCents)} 已过付款期限。如已付款，请忽略此邮件，谢谢。`,
    ].join("\n"),
    ...(replyTo ? { replyTo } : {}),
  });
  return r.ok ? { sent: true } : { sent: false, reason: r.error };
}

/** The welcome email for a portal login made by the office: where to sign in, with what, and that the password must be changed first. */
export function loginWelcomeEmail(site: typeof SITE, l: { name: string; email: string; code?: string | null }, password: string) {
  const url = `${emailSiteUrl()}/login`;
  return {
    to: l.email,
    subject: "Your Foodpac online ordering login · 您的 Foodpac 网上订货账号",
    html: layout({
      site,
      preview: "You can now order online. Your login details are inside.",
      heading: `Welcome, ${l.name}`,
      body:
        `<p style="margin:0">You can now see your prices, order online and follow your deliveries at ${esc(url.replace(/\/login$/, ""))}. Sign in with:</p>` +
        `<p style="margin:12px 0 0">Email: <strong>${esc(l.email)}</strong><br>Starting password: <strong>${esc(password)}</strong>${l.code ? `<br>Customer code: <strong>${esc(l.code)}</strong>` : ""}</p>` +
        `<p style="margin:12px 0 0">The first time you sign in you'll be asked to choose your own password.${l.code ? ` After that you can sign in with your customer code (${esc(l.code)}) or your email.` : ""}</p>` +
        `<p style="margin:16px 0 0;color:#5f7268">您现在可以在网上查看价格、下单和追踪配送。登录邮箱：${esc(l.email)}，初始密码：${esc(password)}。第一次登录时需要先设置您自己的密码。${l.code ? `之后可用客户编号 ${esc(l.code)} 或邮箱登录。` : ""}</p>`,
      button: { label: "Sign in", url },
    }),
    text:
      `Welcome, ${l.name}.\n\nYou can now see your prices, order online and follow your deliveries. Sign in at ${url} with:\n\nEmail: ${l.email}\nStarting password: ${password}\n${l.code ? `Customer code: ${l.code}\n` : ""}\nThe first time you sign in you'll be asked to choose your own password.${l.code ? ` After that you can sign in with your customer code (${l.code}) or your email.` : ""}\n\n` +
      `您现在可以在网上查看价格、下单和追踪配送。登录邮箱：${l.email}，初始密码：${password}。第一次登录时需要先设置您自己的密码。${l.code ? `之后可用客户编号 ${l.code} 或邮箱登录。` : ""}`,
  };
}

/**
 * Welcome emails for logins the office just made, then a note to the office of who got one and
 * who didn't (an email isn't set up, or an address was refused), so no customer is left not knowing.
 */
export async function loginWelcomes(logins: { name: string; email: string; code?: string | null }[], password: string) {
  if (!logins.length) return;
  const site = await business();
  const r = await sendEmailBatch(logins.map((l) => loginWelcomeEmail(site, l, password)));
  const office = officeEmail();
  if (!office) return;
  const failed = r.failed.length
    ? `<p style="margin:12px 0 0"><strong>${r.failed.length} not sent:</strong></p><ul style="margin:6px 0 0;padding-left:18px">${r.failed.map((f) => `<li>${esc(f.to)}: ${esc(f.error)}</li>`).join("")}</ul>`
    : "";
  await sendEmail({
    to: office,
    subject: `Welcome emails: ${r.sent} sent${r.failed.length ? `, ${r.failed.length} not sent` : ""}`,
    html: layout({
      site,
      heading: "Customer login emails",
      body: `<p style="margin:0">${r.sent} customers were emailed their login and starting password.</p>${failed}`,
    }),
    text: `${r.sent} customers were emailed their login and starting password.${r.failed.length ? `\n\n${r.failed.length} not sent:\n${r.failed.map((f) => `${f.to}: ${f.error}`).join("\n")}` : ""}`,
  });
}

/**
 * "Forgot password": a link to choose a new one, valid for an hour. `loginEmail` is set when the
 * person typed their business email and the login uses a different one, so they learn which it is.
 */
export async function passwordReset(to: string, name: string, link: string, loginEmail?: string) {
  const login = loginEmail && loginEmail !== to ? loginEmail : null;
  await sendEmail({
    to,
    subject: "Reset your Foodpac password",
    html: layout({
      site: await business(),
      preview: "Choose a new password. The link works once, for the next hour.",
      heading: `Hi ${name.split(" ")[0]}, reset your password`,
      body: `<p style="margin:0">Someone (hopefully you) asked to reset the password for this email. The link works once, for the next hour.</p>${
        login ? `<p style="margin:12px 0 0">You sign in with <strong>${esc(login)}</strong>.</p>` : ""
      }`,
      button: { label: "Choose a new password", url: link },
      footer: "Didn't ask for this? Ignore this email: your password stays the same.",
    }),
    text: `Reset your Foodpac password (link works once, for the next hour):\n${link}\n${login ? `\nYou sign in with ${login}.\n` : ""}\nDidn't ask for this? Ignore this email: your password stays the same.`,
  });
}

/** "Forgot password" for an email with no login: says so, instead of leaving them waiting for nothing. */
export async function passwordResetNoAccount(to: string) {
  const site = await business();
  const base = emailSiteUrl();
  const contact = site.phone ? ` or call ${site.phone}` : "";
  await sendEmail({
    to,
    subject: "Your Foodpac password reset request",
    html: layout({
      site,
      preview: "We don't have a login with this email address.",
      heading: "We couldn't find a login for this email",
      body: `<p style="margin:0">Someone (hopefully you) asked to reset a Foodpac password for <strong>${esc(to)}</strong>, but no login uses this address.</p>
<p style="margin:12px 0 0">If you have an account, try the email you sign in with, or reply to this email${esc(contact)} and we'll reset it for you. New to Foodpac? You can open a trade account online.</p>`,
      button: { label: "Open a trade account", url: `${base}/register` },
      footer: "Didn't ask for this? You can ignore this email.",
    }),
    text: `Someone asked to reset a Foodpac password for ${to}, but no login uses this address.\n\nIf you have an account, try the email you sign in with, or reply to this email${contact} and we'll reset it for you.\n\nNew to Foodpac? Open a trade account: ${base}/register\n\nDidn't ask for this? You can ignore this email.`,
    ...(site.email ? { replyTo: site.email } : {}),
  });
}

/**
 * Emails a final invoice to the customer, with a statement of every invoice they still owe on.
 * Returns the address it went to, or null if it couldn't be sent. Records when it went.
 */
export async function sendInvoice(db: DB, salesOrderId: string): Promise<{ sent: true; to: string } | { sent: false; reason: string }> {
  const [row] = await db
    .select({ so: salesOrders, buyer: customers })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(eq(salesOrders.id, salesOrderId))
    .limit(1);
  if (!row) return { sent: false, reason: "Order not found." };
  const { so, buyer } = row;
  const customer = buyer.name;
  if (so.invoiceStatus !== "final" || !so.invoicedAt) return { sent: false, reason: "This order isn't confirmed yet, so it has no tax invoice to email." };
  if (so.status === "cancelled") return { sent: false, reason: "This order is cancelled." };
  const [items, s, to] = await Promise.all([
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)).orderBy(asc(salesOrderItems.sku)),
    getSettings(db),
    customerEmail(db, so.customerId),
  ]);
  if (!to) return { sent: false, reason: "This customer has no email address. Add an accounts email on their customer page." };
  const today = todayIn(s.timezone);
  const statement = await accountStatement(db, so.customerId, today, s.timezone);
  // Goods split off onto back orders: still to come, not charged on this invoice.
  const shipping = await shippingOf(db, so);
  const stillText = shipping.still.map((b) => `${b.id === so.id ? "Waiting for stock" : `Back order ${b.number}`}: ${b.items.map((i) => `${i.name} × ${i.qty} ${i.unit}`).join(", ")}`);
  // The tax invoice's own number and date (INV-…, the order day unless staff changed it).
  const inv = invoiceNo(so.number);
  const issuedOn = dayAt(invoiceDay(so, s.timezone));
  const day = (d: Date) => new Intl.DateTimeFormat("en-AU", { timeZone: s.timezone, day: "numeric", month: "short", year: "numeric" }).format(d);
  const due = (d: string | null) => (d ? prettyDate(d, { day: "numeric", month: "short", year: "numeric" }) : "On receipt");
  const base = emailSiteUrl();
  const link = `${base}/portal/orders/${so.id}/invoice`;
  const paid = so.paymentStatus === "paid";
  const site = siteInfo(s);
  // Replies go to whoever handles accounts: the business email in Settings, else the office inbox.
  const replyTo = site.email || officeEmail();

  const summary = rows([
    ["Invoice", `<strong>${esc(inv)}</strong>`],
    ["Issued", esc(day(issuedOn))],
    ...(paid ? ([["Status", "Paid, thank you"]] as [string, string][]) : ([["Due", esc(due(so.dueDate))]] as [string, string][])),
    [so.pickup ? "Picked up from" : "Deliver to", esc(so.address)],
  ]);
  const lines =
    itemTable(items.map(emailLine)) +
    rows([
      ["Subtotal (ex GST)", aud(so.subtotalCents)],
      ...promoRow(so),
      [so.pickup ? "Pickup" : "Delivery", so.deliveryFeeCents ? aud(so.deliveryFeeCents) : "Free"],
      ["GST", aud(so.gstCents)],
      ["Total (incl. GST)", `<strong style="font-size:16px">${aud(so.totalCents)}</strong>`],
      ...(so.creditAppliedCents ? ([["Paid with store credit", `−${aud(so.creditAppliedCents)}`]] as [string, string][]) : []),
      ...(so.paidCents ? ([["Payments received", `−${aud(so.paidCents)}`]] as [string, string][]) : []),
      ...(!paid && (so.creditAppliedCents || so.paidCents) ? ([["Amount due", `<strong>${aud(amountDue(so))}</strong>`]] as [string, string][]) : []),
    ]);
  const statementHtml = statement.invoices.length
    ? `<h2 style="margin:28px 0 4px;font-size:17px;color:#113a27">Statement of account</h2>
<p style="margin:0;font-size:13px;color:#5f7268">Open invoices for ${esc(customer)} as of ${esc(prettyDate(today, { day: "numeric", month: "long", year: "numeric" }))}${
        statement.overdueCents ? ` · <strong style="color:#b42318">${aud(statement.overdueCents)} overdue</strong>` : ""
      }</p>
${statementTable(
  statement.invoices.map((r) => ({
    number: esc(r.number),
    issued: esc(day(dayAt(r.issued))),
    due: esc(due(r.dueDate)),
    amount: aud(r.totalCents),
    overdue: r.overdue,
    current: r.id === so.id,
  })),
  aud(statement.owingCents),
)}`
    : `<p style="margin:24px 0 0;font-size:14px">Your account is all paid up. Thank you.</p>`;
  const still = stillText.length
    ? note(`<strong>Still to send</strong> (${esc(DELIVERY_STATE[shipping.state].label.toLowerCase())})<br>${stillText.map(esc).join("<br>")}<br>These come separately, with their own invoice, once they're in stock.`)
    : "";
  const bank =
    !paid && so.paymentMethod !== "card" && s.bankDetails
      ? note(`<strong>How to pay</strong><br>${esc(s.bankDetails).replace(/\n/g, "<br>")}<br>Please use <strong>${esc(inv)}</strong> as the reference.`)
      : "";

  const text = [
    `Tax invoice ${inv} from ${site.legalName}${site.abn ? ` (ABN ${site.abn})` : ""}`,
    `Issued ${day(issuedOn)}${paid ? " · Paid" : ` · Due ${due(so.dueDate)}`}`,
    "",
    ...items.map((it) => `${soldQty(it)} × ${it.name} (${it.sku}) ${aud(it.lineCents)}`),
    ...promoRow(so).map((r) => r.join(" ")),
    ...(so.deliveryFeeCents ? [`Delivery ${aud(so.deliveryFeeCents)}`] : []),
    `GST ${aud(so.gstCents)}`,
    `Total ${aud(so.totalCents)} incl. GST`,
    ...(!paid && (so.creditAppliedCents || so.paidCents) ? [`Amount due ${aud(amountDue(so))}`] : []),
    ...(stillText.length ? ["", "Still to send (comes separately, with its own invoice):", ...stillText] : []),
    "",
    ...(statement.invoices.length
      ? [
          "Statement of account (open invoices):",
          ...statement.invoices.map((r) => `${r.number}  due ${due(r.dueDate)}${r.overdue ? " (overdue)" : ""}  ${aud(r.totalCents)}`),
          `Total owing ${aud(statement.owingCents)}`,
        ]
      : ["Your account is all paid up. Thank you."]),
    ...(!paid && s.bankDetails && so.paymentMethod !== "card" ? ["", "How to pay:", s.bankDetails, `Reference: ${inv}`] : []),
    "",
    `View or print the invoice: ${link}`,
  ].join("\n");

  // The email says everything the PDF does, so it still goes (without the file) if the PDF can't be made.
  let pdf: Buffer | null = null;
  try {
    const issued = new Intl.DateTimeFormat("en-AU", { timeZone: s.timezone, dateStyle: "long" }).format(issuedOn);
    pdf = await invoicePdf({ so, customer: buyer, items, issued, bankDetails: s.bankDetails, site, shipping });
  } catch (err) {
    console.error("[email] couldn't make the invoice PDF:", err);
    await reportError(err, { area: "Invoice PDF", detail: `Invoice ${inv} was emailed without its PDF.` });
  }

  const result = await sendEmailResult({
    to,
    ...(pdf ? { attachments: [{ filename: `Invoice ${inv.replace(/[^\w.-]+/g, "-")}.pdf`, content: pdf }] } : {}),
    subject: `Tax invoice ${inv} · ${aud(so.totalCents)}${paid ? " · paid" : ` · due ${due(so.dueDate)}`}${await shopTag(db, so.customerId)}`,
    html: layout({
      site,
      preview: `${inv} · ${aud(so.totalCents)}${statement.owingCents ? ` · ${aud(statement.owingCents)} owing on your account` : ""}`,
      heading: `Tax invoice ${inv}`,
      body: `<p style="margin:0">Hi ${esc(customer)}, here is your invoice${pdf ? " (attached as a PDF)" : ""}${statement.invoices.length > 1 ? " and a statement of your account" : ""}.</p>${summary}${lines}${still}${statementHtml}${bank}`,
      button: { label: "View or print the invoice", url: link },
      footer: "Questions about this invoice? Reply to this email.",
    }),
    text,
    ...(replyTo ? { replyTo } : {}),
  });
  if (!result.ok) return { sent: false, reason: result.error };
  await db.update(salesOrders).set({ invoiceSentAt: new Date(), invoiceSentTo: to }).where(eq(salesOrders.id, so.id));
  return { sent: true, to };
}

/**
 * Emails a quote to the customer: every line, the totals, until when it's valid and the notes.
 * The email is the quote (customers don't need a login to read it); they reply to accept.
 * A draft becomes "sent".
 */
export async function sendQuote(db: DB, quoteId: string): Promise<{ sent: true; to: string } | { sent: false; reason: string }> {
  const [row] = await db
    .select({ q: quotes, customer: customers.name, code: customers.code })
    .from(quotes)
    .innerJoin(customers, eq(customers.id, quotes.customerId))
    .where(eq(quotes.id, quoteId))
    .limit(1);
  if (!row) return { sent: false, reason: "Quote not found." };
  const { q, customer, code } = row;
  const [items, s, to] = await Promise.all([
    db.select().from(quoteItems).where(eq(quoteItems.quoteId, q.id)).orderBy(asc(quoteItems.position)),
    getSettings(db),
    customerEmail(db, q.customerId),
  ]);
  if (!to) return { sent: false, reason: "This customer has no email address. Add one on their customer details." };
  const site = siteInfo(s);
  const replyTo = site.email || officeEmail();
  const valid = prettyDate(q.validUntil, { day: "numeric", month: "long", year: "numeric" });
  const summary = rows([
    ["Quote", `<strong>${esc(q.number)}</strong>`],
    ["For", `${esc(customer)} (${esc(code)})`],
    ["Valid until", esc(valid)],
  ]);
  const lines =
    itemTable(items.map((it) => ({ ...emailLine(it), detail: [emailLine(it).detail, !it.gst && "GST free"].filter(Boolean).join(" · ") }))) +
    rows([
      ["Subtotal (ex GST)", aud(q.subtotalCents)],
      ["Delivery", q.deliveryFeeCents ? aud(q.deliveryFeeCents) : "Free"],
      ["GST", aud(q.gstCents)],
      ["Total (incl. GST)", `<strong style="font-size:16px">${aud(q.totalCents)}</strong>`],
    ]);
  const notes = q.notes ? note(esc(q.notes).replace(/\n/g, "<br>")) : "";
  const text = [
    `Quote ${q.number} from ${site.legalName}${site.abn ? ` (ABN ${site.abn})` : ""}`,
    `For ${customer} (${code}) · valid until ${valid}`,
    "",
    ...items.map((it) => `${soldQty(it)} × ${it.name} (${it.sku}) @ ${aud(asSold(it).priceCents)} = ${aud(it.lineCents)}`),
    ...(q.deliveryFeeCents ? [`Delivery ${aud(q.deliveryFeeCents)}`] : []),
    `GST ${aud(q.gstCents)}`,
    `Total ${aud(q.totalCents)} incl. GST`,
    ...(q.notes ? ["", q.notes] : []),
    "",
    `To go ahead, reply to this email quoting ${q.number}.`,
  ].join("\n");

  const result = await sendEmailResult({
    to,
    subject: `Quote ${q.number} from ${site.name} · ${aud(q.totalCents)}${await shopTag(db, q.customerId)}`,
    html: layout({
      site,
      preview: `${q.number} · ${aud(q.totalCents)} · valid until ${valid}`,
      heading: `Quote ${q.number}`,
      body: `<p style="margin:0">Hi ${esc(customer)}, here is the quote you asked for.</p>${summary}${lines}${notes}<p style="margin:24px 0 0;font-size:14px">To go ahead, just reply to this email quoting <strong>${esc(q.number)}</strong> and we'll book in your delivery.</p>`,
      footer: "Questions about this quote? Reply to this email.",
    }),
    text,
    ...(replyTo ? { replyTo } : {}),
  });
  if (!result.ok) return { sent: false, reason: result.error };
  await db
    .update(quotes)
    .set({ sentAt: new Date(), sentTo: to, ...(q.status === "draft" ? { status: "sent" as const } : {}) })
    .where(eq(quotes.id, q.id));
  return { sent: true, to };
}
