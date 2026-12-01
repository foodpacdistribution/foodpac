import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { emailSiteUrl } from "./site-url";

// Text messages through Twilio (https://twilio.com). Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and
// TWILIO_FROM to turn them on; without them nothing is sent and the app works as before.
// TWILIO_FROM is a mobile number bought in Twilio (+614…: customers can reply, and STOP works), or
// a sender name of up to 11 letters ("Foodpac": must be on ACMA's Sender ID Register, or phones
// show "Unverified"; nobody can reply, so each text carries an opt-out link instead).

const env = (k: string) => process.env[k]?.trim() || undefined;
export const smsFrom = () => env("TWILIO_FROM");
export const smsEnabled = () => !!(env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN") && smsFrom());
/** Whether customers can text back (a number, not a name). */
export const smsTwoWay = () => /^\+\d{8,15}$/.test(smsFrom() ?? "");

/** Where Twilio tells us about replies and deliveries; also what it signs. */
export const smsWebhookUrl = (path: "inbound" | "status") => `${emailSiteUrl()}/api/sms/${path}`;

/**
 * `fatal`: every other message would fail too (wrong key, no credit), so stop. `optedOut`: this
 * number replied STOP to the carrier. `unsure`: no clear answer, so it may have gone: never retried.
 */
export type SmsResult = { ok: true; id: string } | { ok: false; error: string; fatal?: boolean; optedOut?: boolean; unsure?: boolean };

const FATAL: Record<number, string> = {
  20003: "Twilio didn't accept the account details. Check TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.",
  20005: "The Twilio account isn't active. Check its balance and status in Twilio.",
  20404: "Twilio didn't accept the account details. Check TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.",
  21212: "TWILIO_FROM isn't a number or name Twilio can send from.",
  21408: "Texts to Australia aren't switched on in Twilio (Messaging → Settings → Geo permissions).",
  21603: "TWILIO_FROM isn't a number or name Twilio can send from.",
  21606: "TWILIO_FROM isn't a number or name Twilio can send from.",
  21608: "The Twilio account is still a trial, which only texts numbers verified in Twilio. Upgrade it first.",
  21659: "TWILIO_FROM isn't a number or name Twilio can send from.",
  21660: "TWILIO_FROM isn't a number or name Twilio can send from.",
};
const ONE: Record<number, string> = {
  21211: "Not a working mobile number.",
  21610: "This number has opted out.",
  21614: "Not a working mobile number.",
};

/** Sends one text. Never throws. `ref` is our id for it, which comes back with its delivery report. */
export async function sendSms(m: { to: string; body: string; ref?: string }, opts: { pauseMs?: number } = {}): Promise<SmsResult> {
  const sid = env("TWILIO_ACCOUNT_SID");
  const token = env("TWILIO_AUTH_TOKEN");
  const from = smsFrom();
  if (!sid || !token || !from) return { ok: false, fatal: true, error: "Texts aren't set up yet (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM)." };
  const form = new URLSearchParams({ To: m.to, From: from, Body: m.body });
  if (m.ref) form.set("StatusCallback", `${smsWebhookUrl("status")}?m=${m.ref}`);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      // Refused for going too fast: nothing was sent, so it's safe to ask again.
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, (opts.pauseMs ?? 1500) * (attempt + 1)));
        continue;
      }
      const data = (await res.json().catch(() => null)) as { sid?: string; code?: number; message?: string } | null;
      if (res.ok && data?.sid) return { ok: true, id: data.sid };
      const code = data?.code ?? 0;
      console.warn(`[sms] Twilio answered ${res.status} (${code}): ${data?.message ?? ""}`);
      if (FATAL[code]) return { ok: false, fatal: true, error: FATAL[code] };
      if (res.status === 401 || res.status === 403) return { ok: false, fatal: true, error: FATAL[20003] };
      if (res.status === 429) return { ok: false, fatal: true, error: "Twilio is limiting how fast we send. Continue in a few minutes." };
      if (ONE[code]) return { ok: false, error: ONE[code], optedOut: code === 21610 };
      if (res.ok || res.status >= 500) return { ok: false, unsure: true, error: "No clear answer from Twilio, so it may have gone." };
      return { ok: false, error: `Twilio refused it (${code || res.status})${data?.message ? `: ${data.message}` : ""}` };
    } catch (err) {
      console.warn(`[sms] couldn't reach Twilio: ${(err as Error).name}`);
      return { ok: false, unsure: true, error: "No clear answer from Twilio, so it may have gone." };
    }
  }
}

/** Whether a request really is from Twilio: its signature is over the address it called and the fields it sent. */
export function fromTwilio(url: string, fields: Record<string, string>, signature: string | null) {
  const token = env("TWILIO_AUTH_TOKEN");
  if (!token || !signature) return false;
  const signed = url + Object.keys(fields).sort().map((k) => k + fields[k]).join("");
  const want = Buffer.from(createHmac("sha1", token).update(signed, "utf8").digest("base64"));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Twilio's request: its fields when it's genuine, else null. */
export async function readTwilio(req: Request, path: "inbound" | "status") {
  const fields = Object.fromEntries([...(await req.formData().catch(() => new FormData())).entries()].map(([k, v]) => [k, String(v)]));
  return fromTwilio(smsWebhookUrl(path) + new URL(req.url).search, fields, req.headers.get("x-twilio-signature")) ? fields : null;
}
