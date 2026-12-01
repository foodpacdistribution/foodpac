"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers, settings } from "@/lib/db/schema";
import { UserError } from "@/lib/planning";
import { reportError } from "@/lib/report-error";
import { sendSms, smsEnabled, smsTwoWay } from "@/lib/sms";
import { createCampaign, orderLink, recordConsent, resumeCampaign, runCampaign, stopCampaign } from "@/lib/sms-campaigns";
import { auMobile, composeSms, MAX_SMS_BODY, showMobile } from "@/lib/sms-text";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (list: unknown) => (Array.isArray(list) ? list.map(String).filter((x) => UUID.test(x)).slice(0, 5000) : []);

/** Sends after the answer has gone back, so the page shows it on its way. */
function sendLater(id: string) {
  after(async () => {
    try {
      await runCampaign(await getDb(), id);
    } catch (err) {
      await reportError(err, { area: "Text messages", detail: "A send stopped part-way. Open Text Messages and continue it." });
    }
  });
}

export async function sendCampaign(input: { id: string; body: string; orderLink: boolean; customerIds: string[] }) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (!UUID.test(String(input.id))) throw new UserError("Reload the page and try again.");
    const n = await createCampaign(await getDb(), { id: input.id, body: String(input.body ?? ""), orderLink: input.orderLink === true, customerIds: ids(input.customerIds), by: user.id });
    if (n !== null) sendLater(input.id);
    revalidatePath("/admin/sms");
    return { message: n === null ? "Already sent" : n === 1 ? "Sending 1 text" : `Sending ${n} texts` };
  });
}

/** One text to a staff member's own mobile, to see how it looks. */
export async function sendTestSms(mobile: string, body: string, withLink: boolean) {
  return attempt(async () => {
    await assertUser(STAFF);
    const to = auMobile(mobile);
    if (!to) throw new UserError("Enter an Australian mobile number, e.g. 0412 345 678.");
    const text = String(body ?? "").trim();
    if (!text) throw new UserError("Write the message first.");
    if (text.length > MAX_SMS_BODY) throw new UserError(`The message is too long. Keep it under ${MAX_SMS_BODY} characters.`);
    if (!smsEnabled()) throw new UserError("Texts aren't set up yet (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM).");
    const full = composeSms({ body: text, name: "Test Cafe", code: "C1001", link: withLink ? orderLink() : null, optOut: smsTwoWay() ? { kind: "reply" } : { kind: "link", url: orderLink().replace(/\/order$/, "/s/test") } });
    const r = await sendSms({ to, body: full });
    if (!r.ok) throw new UserError(r.error);
    return { message: `Test text sent to ${showMobile(to)}` };
  });
}

export async function continueCampaign(id: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!UUID.test(id)) throw new UserError("Reload the page and try again.");
    await resumeCampaign(await getDb(), id);
    sendLater(id);
    revalidatePath("/admin/sms");
    return { message: "Sending the rest" };
  });
}

export async function haltCampaign(id: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!UUID.test(id)) throw new UserError("Reload the page and try again.");
    await stopCampaign(await getDb(), id);
    revalidatePath("/admin/sms");
    return { message: "Stopped" };
  });
}

/** Staff record that these customers agreed to texts (or take it back). Kept with who recorded it and when. */
export async function setConsent(customerIds: string[], on: boolean) {
  return attempt(async () => {
    const list = ids(customerIds);
    // Many at once is the admin's call: the business has to be able to show each one agreed.
    const user = await assertUser(list.length > 1 && on ? ["admin"] : STAFF);
    const n = await recordConsent(await getDb(), list, on === true, "office", user.id);
    revalidatePath("/admin/sms");
    return { message: on ? `${n} customers marked as agreed to texts` : `${n} customers won't be texted` };
  });
}

/** The mobile texts go to, when the customer's phone isn't one. Blank goes back to the phone. */
export async function setMobile(customerId: string, mobile: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const raw = String(mobile ?? "").trim();
    const m = auMobile(raw);
    if (raw && !m) throw new UserError("Enter an Australian mobile number, e.g. 0412 345 678.");
    if (!UUID.test(customerId)) throw new UserError("Customer not found.");
    await (await getDb()).update(customers).set({ mobile: m ? showMobile(m) : null }).where(eq(customers.id, customerId));
    revalidatePath("/admin/sms");
    return { message: "Saved" };
  });
}

export async function setReorderTexts(on: boolean) {
  return attempt(async () => {
    await assertUser(["admin"]);
    await (await getDb()).update(settings).set({ restockTexts: on === true }).where(eq(settings.id, 1));
    revalidatePath("/admin/sms");
    return { message: on ? "Reorder reminder texts on" : "Reorder reminder texts off" };
  });
}
