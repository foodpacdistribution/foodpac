import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { siteInfo } from "@/app/(site)/site-info";
import { prettyDate } from "./dates";
import type { DB } from "./db";
import { customerLogins, customers, smsCampaigns, smsMessages, smsOptOuts, smsReplies, users } from "./db/schema";
import { esc, layout, officeEmail, rows, sendEmail } from "./email";
import { lastOrderDays } from "./pipeline";
import { getSettings, UserError } from "./planning";
import { customersDueRestock } from "./restock";
import { deliveryDates } from "./shop";
import { emailSiteUrl } from "./site-url";
import { sendSms, smsEnabled, smsTwoWay } from "./sms";
import { auMobile, composeSms, MAX_SMS_BODY, replyKind, showMobile, smsSegments } from "./sms-text";
import { formatMinutesClock, nowSecondsIn, todayIn } from "./time";

// Texts to customers: offers and reminders the office writes, and (when switched on) a reminder
// each morning to regulars due to reorder. Only customers who agreed to texts get them, never a
// number that opted out, and every text says who it's from and how to stop (the Spam Act).

/** Most texts in one send. */
const MAX_RECIPIENTS = 2000;
/** Texts sent at once. */
const AT_ONCE = 8;
/** A send stops for breath before the server would cut it off; "Continue" carries on. */
const BUDGET_MS = 240_000;
/** A text marked as being sent for this long was cut off part-way: it may have gone, so it isn't sent again. */
const STUCK_MS = 10 * 60_000;

/** Codes in opt-out links: no letters or digits that look alike. */
const ABC = "abcdefghjkmnpqrstuvwxyz23456789";
const newCode = () => Array.from(randomBytes(9), (b) => ABC[b % ABC.length]).join("");
const optOutUrl = (code: string) => `${emailSiteUrl()}/s/${code}`;
/** The order page, short enough for a text (redirected in next.config). */
export const orderLink = () => `${emailSiteUrl()}/order`;

export type SmsContact = {
  id: string;
  code: string;
  name: string;
  /** +614…, or null when neither the mobile nor the phone is one. */
  mobile: string | null;
  /** What's kept in the mobile field, for editing. */
  mobileField: string | null;
  consentAt: string | null;
  consentVia: "register" | "portal" | "office" | null;
  optedOut: boolean;
  lastOrderOn: string | null;
  /** A regular who has reached their usual gap between orders. */
  due: boolean;
  storeType: string | null;
  stage: string;
};

const numberOf = (c: { mobile: string | null; phone: string | null }) => auMobile(c.mobile) ?? auMobile(c.phone);

/** Every active customer, with whether they can be texted and what's needed to pick who to text. */
export async function smsContacts(db: DB): Promise<SmsContact[]> {
  const s = await getSettings(db);
  const today = todayIn(s.timezone);
  const [list, outs, last, due] = await Promise.all([
    db
      .select({
        id: customers.id,
        code: customers.code,
        name: customers.name,
        phone: customers.phone,
        mobile: customers.mobile,
        consentAt: customers.smsConsentAt,
        consentVia: customers.smsConsentVia,
        storeType: customers.storeType,
        stage: customers.salesStage,
      })
      .from(customers)
      .where(eq(customers.active, true))
      .orderBy(asc(customers.name)),
    db.select({ phone: smsOptOuts.phone }).from(smsOptOuts),
    lastOrderDays(db, s.timezone, today),
    customersDueRestock(db, "text"),
  ]);
  const out = new Set(outs.map((o) => o.phone));
  const dueIds = new Set(due.map((d) => d.id));
  return list.map((c) => {
    const mobile = numberOf(c);
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      mobile,
      mobileField: c.mobile,
      consentAt: c.consentAt?.toISOString() ?? null,
      consentVia: c.consentVia,
      optedOut: !!mobile && out.has(mobile),
      lastOrderOn: last.get(c.id) ?? null,
      due: dueIds.has(c.id),
      storeType: c.storeType,
      stage: c.stage,
    };
  });
}

/** Records (or takes back) that customers agreed to texts. A number that opted out stays out: only its owner can undo that. */
export async function recordConsent(db: DB, ids: string[], on: boolean, via: "register" | "portal" | "office", by: string | null) {
  if (!ids.length) return 0;
  const r = await db
    .update(customers)
    .set(on ? { smsConsentAt: new Date(), smsConsentVia: via, smsConsentBy: by } : { smsConsentAt: null, smsConsentVia: null, smsConsentBy: null })
    // Agreed already: when and how they first did is kept.
    .where(and(inArray(customers.id, ids), on ? isNull(customers.smsConsentAt) : isNotNull(customers.smsConsentAt)))
    .returning({ id: customers.id });
  return r.length;
}

export async function optOut(db: DB, phone: string, via: "reply" | "link" | "portal" | "carrier") {
  await db.insert(smsOptOuts).values({ phone, via }).onConflictDoNothing();
}
export async function optIn(db: DB, phone: string) {
  await db.delete(smsOptOuts).where(eq(smsOptOuts.phone, phone));
}

/** Whether a customer gets texts, and the mobile they go to, for their profile. */
export async function ownTexts(db: DB, c: { mobile: string | null; phone: string | null; smsConsentAt: Date | null }) {
  const phone = numberOf(c);
  const [out] = phone ? await db.select({ phone: smsOptOuts.phone }).from(smsOptOuts).where(eq(smsOptOuts.phone, phone)).limit(1) : [];
  return { on: !!c.smsConsentAt && !!phone && !out, mobile: phone ? showMobile(phone) : "" };
}

/** The customer's own choice on their profile. Agreeing needs a mobile to text. */
export async function setOwnTexts(db: DB, customerId: string, on: boolean, mobileInput: string) {
  const [c] = await db.select({ mobile: customers.mobile, phone: customers.phone }).from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!c) throw new UserError("Customer not found.");
  if (!on) {
    const phone = numberOf(c);
    await recordConsent(db, [customerId], false, "portal", null);
    if (phone) await optOut(db, phone, "portal");
    return;
  }
  const phone = auMobile(mobileInput);
  if (!phone) throw new UserError("Enter an Australian mobile number, e.g. 0412 345 678.");
  const [out] = await db.select({ via: smsOptOuts.via }).from(smsOptOuts).where(eq(smsOptOuts.phone, phone)).limit(1);
  // Stopped from the phone itself: started again from it too (the network blocks it until then, and
  // nobody can sign up someone else's number that said stop).
  if (out && (out.via === "reply" || out.via === "carrier")) throw new UserError("This number replied STOP to our texts. Reply START to the same number to get them again.");
  if (out && phone !== numberOf(c)) throw new UserError("This number has opted out of our texts. Use another number, or contact us.");
  await db.update(customers).set({ mobile: showMobile(phone) }).where(eq(customers.id, customerId));
  await recordConsent(db, [customerId], true, "portal", null);
  await optIn(db, phone);
}

type Draft = { customerId: string; name: string; phone: string; body: string; segments: number; code: string };

function draft(c: { id: string; name: string; code: string; phone: string }, body: string, link: string | null, zh?: boolean): Draft {
  const code = newCode();
  const text = composeSms({ body, name: c.name, code: c.code, link, zh, optOut: smsTwoWay() ? { kind: "reply" } : { kind: "link", url: optOutUrl(code) } });
  return { customerId: c.id, name: c.name, phone: c.phone, body: text, segments: smsSegments(text).parts, code };
}

async function saveDrafts(db: DB, id: string, drafts: Draft[]) {
  for (let i = 0; i < drafts.length; i += 200) await db.insert(smsMessages).values(drafts.slice(i, i + 200).map((d) => ({ ...d, campaignId: id }))).onConflictDoNothing();
}

/** Those of these customers who may be texted, one per number. */
async function mayText(db: DB, ids: string[]) {
  if (!ids.length) return [];
  const [list, outs] = await Promise.all([
    db
      .select({ id: customers.id, name: customers.name, code: customers.code, phone: customers.phone, mobile: customers.mobile })
      .from(customers)
      .where(and(inArray(customers.id, ids), eq(customers.active, true), isNotNull(customers.smsConsentAt)))
      .orderBy(asc(customers.name)),
    db.select({ phone: smsOptOuts.phone }).from(smsOptOuts),
  ]);
  const taken = new Set(outs.map((o) => o.phone));
  return list.flatMap((c) => {
    const phone = numberOf(c);
    if (!phone || taken.has(phone)) return [];
    taken.add(phone);
    return [{ id: c.id, name: c.name, code: c.code, phone }];
  });
}

/**
 * Gets a send ready (its texts queued, nothing sent yet; see runCampaign). `id` comes from the
 * form, so a double tap or a retry is the same send. Who may be texted is worked out again here,
 * whatever the form showed. Returns how many texts are queued, or null when it was already made.
 */
export async function createCampaign(db: DB, input: { id: string; body: string; orderLink: boolean; customerIds: string[]; by: string }, now = new Date()) {
  if (!smsEnabled()) throw new UserError("Texts aren't set up yet (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM).");
  const body = input.body.trim();
  if (!body) throw new UserError("Write the message first.");
  if (body.length > MAX_SMS_BODY) throw new UserError(`The message is too long. Keep it under ${MAX_SMS_BODY} characters.`);
  const hour = Math.floor(nowSecondsIn((await getSettings(db)).timezone, now) / 3600);
  if (hour < 8 || hour >= 20) throw new UserError("Texts to customers go out between 8am and 8pm. Send it then.");
  const to = await mayText(db, [...new Set(input.customerIds)]);
  if (!to.length) throw new UserError("None of these customers can be texted: they need a mobile number and to have agreed to texts.");
  if (to.length > MAX_RECIPIENTS) throw new UserError(`Send to at most ${MAX_RECIPIENTS} customers at a time.`);
  const link = input.orderLink ? orderLink() : null;
  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const [c] = await tx.insert(smsCampaigns).values({ id: input.id, kind: "campaign", body, createdBy: input.by }).onConflictDoNothing().returning({ id: smsCampaigns.id });
    if (!c) return null;
    await saveDrafts(tx, c.id, to.map((x) => draft(x, body, link)));
    return to.length;
  });
}

/** Sends what's queued in a send, a few at a time. Safe to run twice at once or again later: each text is claimed by one run. */
export async function runCampaign(db: DB, id: string, opts: { budgetMs?: number } = {}) {
  const until = Date.now() + (opts.budgetMs ?? BUDGET_MS);
  let sent = 0;
  while (Date.now() < until) {
    const batch = await db
      .update(smsMessages)
      .set({ status: "sending", sentAt: new Date() })
      .where(
        sql`${smsMessages.id} in (select m.id from sms_messages m join sms_campaigns c on c.id = m.campaign_id where m.campaign_id = ${id} and m.status = 'queued' and c.stopped_at is null order by m.created_at, m.id limit ${AT_ONCE} for update of m skip locked)`,
      )
      .returning({ id: smsMessages.id, phone: smsMessages.phone, body: smsMessages.body });
    if (!batch.length) break;
    // Anyone who opted out since it was queued.
    const outs = new Set((await db.select({ phone: smsOptOuts.phone }).from(smsOptOuts).where(inArray(smsOptOuts.phone, batch.map((m) => m.phone)))).map((o) => o.phone));
    const fatal = await Promise.all(
      batch.map(async (m) => {
        if (outs.has(m.phone)) {
          await db.update(smsMessages).set({ status: "skipped", error: "Opted out", sentAt: null }).where(eq(smsMessages.id, m.id));
          return null;
        }
        const r = await sendSms({ to: m.phone, body: m.body, ref: m.id });
        if (r.ok) {
          sent++;
          // Its delivery report may have come in already: don't step back from it.
          await db
            .update(smsMessages)
            .set({ providerId: r.id, status: sql`case when ${smsMessages.status} = 'sending' then 'sent' else ${smsMessages.status} end` })
            .where(eq(smsMessages.id, m.id));
          return null;
        }
        if (r.fatal) {
          // Certainly not sent: back in the queue for when it's fixed.
          await db.update(smsMessages).set({ status: "queued", sentAt: null }).where(eq(smsMessages.id, m.id));
          return r.error;
        }
        if (r.optedOut) await optOut(db, m.phone, "carrier");
        await db
          .update(smsMessages)
          .set({ status: r.optedOut ? "skipped" : "failed", error: r.optedOut ? "Opted out" : r.error, ...(r.unsure ? {} : { sentAt: null }) })
          .where(eq(smsMessages.id, m.id));
        return null;
      }),
    );
    const error = fatal.find(Boolean);
    if (error) {
      await db.update(smsCampaigns).set({ stoppedAt: new Date(), error }).where(eq(smsCampaigns.id, id));
      break;
    }
  }
  return sent;
}

/** Carries on with a send that was stopped or cut off. Texts cut off part-way aren't sent again. */
export async function resumeCampaign(db: DB, id: string) {
  await db
    .update(smsMessages)
    .set({ status: "failed", error: "Cut off while sending, so it may have gone." })
    .where(and(eq(smsMessages.campaignId, id), eq(smsMessages.status, "sending"), lt(smsMessages.sentAt, new Date(Date.now() - STUCK_MS))));
  await db.update(smsCampaigns).set({ stoppedAt: null, error: null }).where(eq(smsCampaigns.id, id));
}

/** Stops a send: what's queued stays unsent (and can be continued). */
export async function stopCampaign(db: DB, id: string) {
  await db.update(smsCampaigns).set({ stoppedAt: new Date() }).where(and(eq(smsCampaigns.id, id), isNull(smsCampaigns.stoppedAt)));
}

export async function listCampaigns(db: DB, limit = 30) {
  const list = await db
    .select({ id: smsCampaigns.id, kind: smsCampaigns.kind, body: smsCampaigns.body, createdAt: smsCampaigns.createdAt, stoppedAt: smsCampaigns.stoppedAt, error: smsCampaigns.error, by: users.name })
    .from(smsCampaigns)
    .leftJoin(users, eq(users.id, smsCampaigns.createdBy))
    .orderBy(desc(smsCampaigns.createdAt))
    .limit(limit);
  if (!list.length) return [];
  const ids = list.map((c) => c.id);
  const [counts, problems] = await Promise.all([
    db
      .select({ id: smsMessages.campaignId, status: smsMessages.status, n: count(), parts: sql<number>`sum(${smsMessages.segments})::int`, latest: sql<string | null>`max(${smsMessages.sentAt})::text` })
      .from(smsMessages)
      .where(inArray(smsMessages.campaignId, ids))
      .groupBy(smsMessages.campaignId, smsMessages.status),
    db
      .select({ id: smsMessages.campaignId, name: smsMessages.name, phone: smsMessages.phone, status: smsMessages.status, error: smsMessages.error })
      .from(smsMessages)
      .where(and(inArray(smsMessages.campaignId, ids), inArray(smsMessages.status, ["failed", "skipped"])))
      .orderBy(asc(smsMessages.name))
      .limit(500),
  ]);
  return list.map((c) => {
    const n = (s: string) => counts.find((x) => x.id === c.id && x.status === s)?.n ?? 0;
    return {
      ...c,
      total: counts.filter((x) => x.id === c.id).reduce((t, x) => t + x.n, 0),
      parts: counts.filter((x) => x.id === c.id && (x.status === "sent" || x.status === "delivered")).reduce((t, x) => t + x.parts, 0),
      queued: n("queued"),
      sending: n("sending"),
      sent: n("sent") + n("delivered"),
      delivered: n("delivered"),
      failed: n("failed"),
      skipped: n("skipped"),
      problems: problems.filter((x) => x.id === c.id).map(({ name, phone, error }) => ({ name, phone, error })),
    };
  });
}

/** Twilio's word on a text: it arrived, or it couldn't be delivered. */
export async function deliveryReport(db: DB, messageId: string, fields: Record<string, string>) {
  const s = fields.MessageStatus;
  if (s !== "delivered" && s !== "undelivered" && s !== "failed") return;
  await db
    .update(smsMessages)
    .set(s === "delivered" ? { status: "delivered", error: null } : { status: "failed", error: `Not delivered${fields.ErrorCode ? ` (Twilio ${fields.ErrorCode})` : ""}` })
    // A late or repeated report never takes back a delivery.
    .where(and(eq(smsMessages.id, messageId), inArray(smsMessages.status, ["sending", "sent", "failed"])));
}

/** The customer with this number: one who agreed to texts first. */
async function customerByNumber(db: DB, phone: string) {
  const list = await db.select({ id: customers.id, name: customers.name, phone: customers.phone, mobile: customers.mobile, consentAt: customers.smsConsentAt }).from(customers);
  const same = list.filter((c) => numberOf(c) === phone);
  return same.find((c) => c.consentAt) ?? same[0] ?? null;
}

/** A customer texted us: STOP and START take effect at once; anything else is kept and emailed to the office. */
export async function receiveReply(db: DB, m: { providerId: string; from: string; body: string }) {
  const c = await customerByNumber(db, m.from);
  const kind = replyKind(m.body);
  if (kind === "stop") await optOut(db, m.from, "reply");
  if (kind === "start") await optIn(db, m.from);
  const [fresh] = await db
    .insert(smsReplies)
    .values({ providerId: m.providerId, phone: m.from, customerId: c?.id ?? null, body: m.body.slice(0, 2000) })
    .onConflictDoNothing()
    .returning({ id: smsReplies.id });
  const to = officeEmail();
  if (!fresh || kind !== "other" || !to) return;
  const who = c?.name ?? showMobile(m.from);
  await sendEmail({
    to,
    subject: `Text from ${who}`,
    html: layout({
      site: siteInfo(await getSettings(db)),
      preview: m.body.slice(0, 120),
      heading: `Text from ${who}`,
      body: rows([["From", esc(`${who} · ${showMobile(m.from)}`)], ["Message", esc(m.body).replace(/\n/g, "<br>")]]),
      ...(c ? { button: { label: "Open the customer", url: `${emailSiteUrl()}/admin/customers/${c.id}` } } : {}),
    }),
    text: `Text from ${who} (${showMobile(m.from)}):\n\n${m.body}`,
  });
}

export async function listReplies(db: DB, limit = 100) {
  return db
    .select({ id: smsReplies.id, phone: smsReplies.phone, body: smsReplies.body, at: smsReplies.createdAt, customerId: smsReplies.customerId, name: customers.name })
    .from(smsReplies)
    .leftJoin(customers, eq(customers.id, smsReplies.customerId))
    .orderBy(desc(smsReplies.createdAt))
    .limit(limit);
}

/** The number an opt-out link is for, or null if it isn't one of ours. */
export async function optOutByCode(db: DB, code: string) {
  if (!/^[a-z0-9]{9}$/.test(code)) return null;
  const [m] = await db.select({ phone: smsMessages.phone }).from(smsMessages).where(eq(smsMessages.code, code)).limit(1);
  if (!m) return null;
  const [o] = await db.select({ phone: smsOptOuts.phone }).from(smsOptOuts).where(eq(smsOptOuts.phone, m.phone)).limit(1);
  return { phone: m.phone, done: !!o };
}

/**
 * This morning's reorder reminders by text, when they're switched on: regulars who have reached
 * their usual gap and agreed to texts, once per gap. In Chinese to customers who use the shop in it.
 */
export async function sendReorderTexts(db: DB, now = new Date()) {
  const s = await getSettings(db);
  if (!s.restockTexts || !smsEnabled()) return { sent: 0, due: 0 };
  // Run late (or by hand) at night: they'd still be due tomorrow.
  const hour = Math.floor(nowSecondsIn(s.timezone, now) / 3600);
  if (hour < 8 || hour >= 20) return { sent: 0, due: 0 };
  const due = await customersDueRestock(db, "text");
  const to = await mayText(db, due.map((d) => d.id));
  if (!to.length) return { sent: 0, due: due.length };
  const locales = new Map(
    (await db.select({ id: customerLogins.customerId, locale: users.locale }).from(customerLogins).innerJoin(users, eq(users.id, customerLogins.userId)).where(inArray(customerLogins.customerId, to.map((c) => c.id)))).map((u) => [u.id, u.locale]),
  );
  const [next] = deliveryDates(s, 1, now);
  // Before the cut-off it can still go today; after it, "order by 8am" would read as already too late.
  const at = formatMinutesClock(s.orderCutoffMin);
  const sameDay = next === todayIn(s.timezone, now);
  const en = `Foodpac: Hi {name}, time to restock? ${!next ? "Order online" : sameDay ? `Order by ${at} for delivery today` : `Order now for ${prettyDate(next, { weekday: "short", day: "numeric", month: "short" })} delivery`}:`;
  const zh = `Foodpac：{name}您好，该补货了吗？${!next ? "网上下单" : sameDay ? `${at}前下单，今天送达` : `现在下单，${Number(next.slice(5, 7))}月${Number(next.slice(8))}日送达`}：`;
  const campaignId = await db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const drafts: Draft[] = [];
    for (const c of to) {
      const d = due.find((x) => x.id === c.id)!;
      // Claim it: only one run gets to text this customer for this gap.
      const [claimed] = await tx
        .update(customers)
        .set({ restockTextedAt: now })
        .where(and(eq(customers.id, c.id), sql`(${customers.restockTextedAt} is null or ${customers.restockTextedAt} < ${d.lastOrderOn}::date)`))
        .returning({ id: customers.id });
      if (claimed) drafts.push(locales.get(c.id) === "zh" ? draft(c, zh, orderLink(), true) : draft(c, en, orderLink()));
    }
    if (!drafts.length) return null;
    const [c] = await tx.insert(smsCampaigns).values({ kind: "reorder", body: en }).returning({ id: smsCampaigns.id });
    await saveDrafts(tx, c.id, drafts);
    return c.id;
  });
  return { sent: campaignId ? await runCampaign(db, campaignId) : 0, due: due.length };
}
