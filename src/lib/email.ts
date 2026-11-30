import "server-only";
import { SITE, type SiteInfo } from "@/app/(site)/site-info";
import { emailSiteUrl } from "./site-url";

// Email through Resend (https://resend.com). Set RESEND_API_KEY to turn it on; without it
// nothing is sent and the app works as before. Mail comes from our own domain, which is verified
// in Resend; EMAIL_FROM overrides it. (Resend's onboarding@resend.dev test sender only delivers to
// the Resend account's own address, so it must never be the default: customers would get nothing.)

const RESEND_URL = "https://api.resend.com/emails";

/**
 * The API key. Only its first word: a value pasted with more on the following lines (another
 * VAR=... line copied along with it) would otherwise make every request fail with an invalid header.
 */
export const resendKey = () => process.env.RESEND_API_KEY?.trim().split(/\s+/)[0] || undefined;

/** True when the key setting has more than the key in it (worth fixing in the environment settings). */
export const resendKeyHasExtra = () => /\s/.test(process.env.RESEND_API_KEY?.trim() ?? "");

export const emailEnabled = () => !!resendKey();

/** Where notifications for the office go (new orders, enquiries, sign-ups). */
export const officeEmail = () => process.env.OFFICE_EMAIL?.trim() || null;

export const DEFAULT_FROM = "Foodpac Distribution <orders@foodpacdistribution.com.au>";
const from = () => process.env.EMAIL_FROM?.trim() || DEFAULT_FROM;

export type Email = { to: string | string[]; subject: string; html: string; text: string; replyTo?: string; attachments?: { filename: string; content: Buffer }[] };

/** Turns Resend's refusal into words staff can act on. */
export function explainResendError(status: number, message: string) {
  if (/only send testing emails/i.test(message)) return "Email is still in Resend's test mode, so it only reaches the Resend account's own address. Set EMAIL_FROM to an address on the verified domain.";
  if (/domain is not verified|not verified/i.test(message)) return `The sending domain isn't verified in Resend (${message}).`;
  if (status === 401 || status === 403) return `Resend refused the email: ${message || "check RESEND_API_KEY."}`;
  if (status === 422) return `Resend couldn't send to that address: ${message}`;
  if (status === 429) return "Resend is limiting how fast we send. Try again in a minute.";
  return `Resend refused the email (${status})${message ? `: ${message}` : ""}.`;
}

/**
 * Sends one email and says why if it didn't go. Never throws: an email is a courtesy and must
 * not undo or block the order, sign-up or message that triggered it.
 */
export async function sendEmailResult(msg: Email): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const key = resendKey();
  if (!key) return { ok: false, error: "Email isn't set up (RESEND_API_KEY is missing)." };
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: from(),
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        ...(msg.attachments?.length ? { attachments: msg.attachments.map((a) => ({ filename: a.filename, content: a.content.toString("base64") })) } : {}),
      }),
      signal: AbortSignal.timeout(msg.attachments?.length ? 30_000 : 10_000),
    });
    const body = await res.text();
    if (!res.ok) {
      let message = body.slice(0, 300);
      try {
        message = (JSON.parse(body) as { message?: string }).message ?? message;
      } catch {}
      console.warn(`[email] Resend refused "${msg.subject}" to ${String(msg.to)} (${res.status}): ${message}`);
      return { ok: false, error: explainResendError(res.status, message) };
    }
    let id: string | null = null;
    try {
      id = (JSON.parse(body) as { id?: string }).id ?? null;
    } catch {}
    console.info(`[email] sent "${msg.subject}" to ${String(msg.to)} (${id ?? "no id"})`);
    return { ok: true, id };
  } catch (err) {
    // Never log the raw message: for a malformed key it repeats the whole Authorization header.
    const badKey = (err as Error).message.includes("header");
    console.warn(`[email] couldn't send "${msg.subject}": ${(err as Error).name}${badKey ? " (the RESEND_API_KEY setting isn't a valid key)" : ""}`);
    return {
      ok: false,
      error: badKey
        ? "The RESEND_API_KEY setting isn't a valid key. Paste just the key (re_…) into it, on one line."
        : (err as Error).name === "TimeoutError"
          ? "Resend didn't answer in time. Try again."
          : "Couldn't reach Resend. Try again.",
    };
  }
}

/**
 * Many emails at once (welcome emails to every customer): Resend's batch endpoint, 100 a request,
 * a pause between requests to stay under its rate limit. Says which addresses failed and why.
 * Never throws, like sendEmailResult.
 */
export async function sendEmailBatch(msgs: Email[], opts: { pauseMs?: number } = {}): Promise<{ sent: number; failed: { to: string; error: string }[] }> {
  const key = resendKey();
  const failed: { to: string; error: string }[] = [];
  if (!key) return { sent: 0, failed: msgs.map((m) => ({ to: String(m.to), error: "Email isn't set up (RESEND_API_KEY is missing)." })) };
  let sent = 0;
  for (let i = 0; i < msgs.length; i += 100) {
    const chunk = msgs.slice(i, i + 100);
    if (i > 0) await new Promise((r) => setTimeout(r, opts.pauseMs ?? 1000));
    try {
      const res = await fetch(`${RESEND_URL}/batch`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(chunk.map((m) => ({ from: from(), to: m.to, subject: m.subject, html: m.html, text: m.text, ...(m.replyTo ? { reply_to: m.replyTo } : {}) }))),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        sent += chunk.length;
        console.info(`[email] batch of ${chunk.length} sent ("${chunk[0].subject}")`);
        continue;
      }
      const body = await res.text();
      let message = body.slice(0, 300);
      try {
        message = (JSON.parse(body) as { message?: string }).message ?? message;
      } catch {}
      const error = explainResendError(res.status, message);
      console.warn(`[email] batch of ${chunk.length} refused (${res.status}): ${message}`);
      for (const m of chunk) failed.push({ to: String(m.to), error });
    } catch (err) {
      const error = (err as Error).name === "TimeoutError" ? "Resend didn't answer in time." : "Couldn't reach Resend.";
      console.warn(`[email] batch of ${chunk.length} failed: ${(err as Error).name}`);
      for (const m of chunk) failed.push({ to: String(m.to), error });
    }
  }
  return { sent, failed };
}

/** The From address emails go out with. */
export const senderAddress = () => from();

export type DomainStatus =
  | { kind: "off" }
  | { kind: "test-sender" } // onboarding@resend.dev: only the Resend account owner receives
  | { kind: "unknown"; note: string } // a sending-only key can't read domains; the test email will tell
  | { kind: "missing"; domain: string; others: string[] }
  | { kind: "found"; domain: string; status: string; region: string | null };

/** Whether the sender's domain is set up in the Resend account this API key belongs to. */
export async function emailDomainStatus(): Promise<DomainStatus> {
  const key = resendKey();
  if (!key) return { kind: "off" };
  const domain = /@([^>\s]+)>?\s*$/.exec(from())?.[1]?.toLowerCase() ?? "";
  if (domain === "resend.dev") return { kind: "test-sender" };
  try {
    const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { name?: string; message?: string } | null;
      return { kind: "unknown", note: body?.name === "restricted_api_key" ? "This API key can only send, so it can't read the domain list." : `Resend answered ${res.status}${body?.message ? `: ${body.message}` : ""}` };
    }
    const { data } = (await res.json()) as { data?: { name: string; status: string; region?: string }[] };
    const d = data?.find((x) => x.name.toLowerCase() === domain);
    return d ? { kind: "found", domain, status: d.status, region: d.region ?? null } : { kind: "missing", domain, others: (data ?? []).map((x) => x.name) };
  } catch {
    return { kind: "unknown", note: "Couldn't reach Resend to check." };
  }
}

/** Like sendEmailResult, for emails where only success matters. */
export async function sendEmail(msg: Email): Promise<boolean> {
  return (await sendEmailResult(msg)).ok;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** Escapes text from customers, orders and forms before it goes into an email's HTML. */
export const esc = (s: string | number | null | undefined) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const C = { ink: "#0b2a1c", muted: "#5f7268", line: "#ece6da", cream: "#faf6ee", green: "#113a27", orange: "#e0620c" };
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/**
 * Wraps already-escaped HTML in the Foodpac email: logo header, white card, footer with the
 * company's details. Tables and inline styles only, since that's what every mail client renders.
 * `preview` is the line inboxes show next to the subject.
 */
export function layout(opts: { preview?: string; heading: string; body: string; button?: { label: string; url: string }; footer?: string; site?: SiteInfo }) {
  const base = emailSiteUrl();
  const site = opts.site ?? SITE;
  const button = opts.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 4px"><tr><td style="border-radius:999px;background:${C.orange}">
<a href="${esc(opts.button.url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px">${esc(opts.button.label)} &rarr;</a></td></tr></table>`
    : "";
  const contact = [site.phone && esc(site.phone), site.email && `<a href="mailto:${esc(site.email)}" style="color:${C.muted}">${esc(site.email)}</a>`]
    .filter(Boolean)
    .join(" &nbsp;·&nbsp; ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:${C.cream};-webkit-text-size-adjust:100%">
${opts.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.cream}">${esc(opts.preview)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.cream}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:#ffffff;border-radius:18px 18px 0 0;padding:22px 32px 18px;border-bottom:3px solid ${C.orange}">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle"><a href="${esc(base)}" style="text-decoration:none"><img src="${esc(base)}/brand/foodpac-logo-email.png" width="150" height="54" alt="Foodpac Distribution" style="display:block;border:0;width:150px;height:auto"></a></td>
<td style="vertical-align:middle;padding-left:14px"><span style="display:block;border-left:1px solid ${C.line};padding-left:14px;font-family:${FONT};font-size:10px;font-weight:600;letter-spacing:.22em;color:${C.green}">DISTRIBUTION</span></td>
</tr></table>
</td></tr>
<tr><td style="background:#ffffff;padding:30px 32px 32px;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.ink}">
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;font-weight:700;color:${C.green}">${esc(opts.heading)}</h1>
${opts.body}${button}
${opts.footer ? `<p style="margin:26px 0 0;font-size:13px;color:${C.muted}">${opts.footer}</p>` : ""}
</td></tr>
<tr><td style="background:${C.green};border-radius:0 0 18px 18px;padding:22px 32px;font-family:${FONT};font-size:12px;line-height:1.7;color:#c9d8ce">
<strong style="color:#ffffff;font-size:13px">${esc(site.legalName)}</strong>${site.abn ? ` &nbsp;·&nbsp; ABN ${esc(site.abn)}` : ""}<br>
${esc(site.tagline)} Serving ${esc(site.serviceArea)} &nbsp;·&nbsp; ${esc(site.hours)}<br>
${contact ? `${contact}<br>` : ""}<a href="${esc(base)}" style="color:#ffffff;text-decoration:underline">${esc(base.replace(/^https?:\/\//, ""))}</a>
</td></tr>
</table></td></tr></table></body></html>`;
}

/** Order details and similar facts: label → value rows on a cream panel (values already escaped). */
export const rows = (items: [string, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;background:${C.cream};border-radius:12px"><tr><td style="padding:6px 18px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.5">${items
    .map(
      ([k, v], i) =>
        `<tr><td style="padding:10px 16px 10px 0;color:${C.muted};white-space:nowrap;vertical-align:top;width:1%;${i ? `border-top:1px solid ${C.line}` : ""}">${esc(k)}</td><td style="padding:10px 0;vertical-align:top;${i ? `border-top:1px solid ${C.line}` : ""}">${v}</td></tr>`,
    )
    .join("")}</table></td></tr></table>`;

/** A mailto link in the brand colour (mail clients otherwise show default blue). */
export const mailto = (address: string) => `<a href="mailto:${esc(address)}" style="color:${C.green};font-weight:600">${esc(address)}</a>`;

/** A short note on a cream panel (e.g. bank details, the customer's message). */
export const note = (html: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr><td style="padding:14px 18px;background:${C.cream};border-left:3px solid ${C.orange};border-radius:8px;font-size:14px;line-height:1.6">${html}</td></tr></table>`;

/** The order's lines: product, quantity × price, line total. */
export const itemTable = (items: { name: string; detail: string; qty: number; price: string; total: string }[]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 0;font-size:14px;line-height:1.45">
<tr><td style="padding:0 0 8px;color:${C.muted};font-size:12px;text-transform:uppercase;letter-spacing:.06em">Item</td><td style="padding:0 0 8px;color:${C.muted};font-size:12px;text-transform:uppercase;letter-spacing:.06em;text-align:right">Qty</td><td style="padding:0 0 8px;color:${C.muted};font-size:12px;text-transform:uppercase;letter-spacing:.06em;text-align:right">Total</td></tr>
${items
  .map(
    (it) =>
      `<tr><td style="padding:12px 12px 12px 0;border-top:1px solid ${C.line}">${esc(it.name)}<br><span style="color:${C.muted};font-size:12px">${esc(it.detail)}</span></td><td style="padding:12px 0;border-top:1px solid ${C.line};text-align:right;white-space:nowrap;color:${C.muted}">${it.qty} × ${esc(it.price)}</td><td style="padding:12px 0 12px 12px;border-top:1px solid ${C.line};text-align:right;white-space:nowrap;font-weight:600">${esc(it.total)}</td></tr>`,
  )
  .join("")}</table>`;

/** A statement of account: one row per open invoice (values already escaped), then what's owing. */
export const statementTable = (lines: { number: string; issued: string; due: string; amount: string; overdue: boolean; current: boolean }[], owing: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 0;font-size:14px;line-height:1.45">
<tr>${["Invoice", "Issued", "Due", "Amount"]
    .map((h, i) => `<td style="padding:0 ${i === 3 ? "0" : "12px"} 8px 0;color:${C.muted};font-size:12px;text-transform:uppercase;letter-spacing:.06em;${i === 3 ? "text-align:right" : ""}">${h}</td>`)
    .join("")}</tr>
${lines
  .map(
    (l) =>
      `<tr><td style="padding:10px 12px 10px 0;border-top:1px solid ${C.line};${l.current ? "font-weight:600" : ""}">${l.number}${l.current ? ` <span style="color:${C.muted};font-weight:400;font-size:12px">(this invoice)</span>` : ""}</td><td style="padding:10px 12px 10px 0;border-top:1px solid ${C.line};white-space:nowrap;color:${C.muted}">${l.issued}</td><td style="padding:10px 12px 10px 0;border-top:1px solid ${C.line};white-space:nowrap;${l.overdue ? `color:#b42318;font-weight:600` : `color:${C.muted}`}">${l.due}${l.overdue ? " · overdue" : ""}</td><td style="padding:10px 0;border-top:1px solid ${C.line};text-align:right;white-space:nowrap">${l.amount}</td></tr>`,
  )
  .join("")}
<tr><td colspan="3" style="padding:12px 12px 0 0;border-top:2px solid ${C.ink};font-weight:700">Total owing</td><td style="padding:12px 0 0;border-top:2px solid ${C.ink};text-align:right;white-space:nowrap;font-weight:700;font-size:16px">${owing}</td></tr>
</table>`;
