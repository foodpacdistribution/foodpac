import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { smsEnabled, smsFrom, smsTwoWay, smsWebhookUrl } from "@/lib/sms";
import { listCampaigns, listReplies, orderLink, smsContacts } from "@/lib/sms-campaigns";
import { todayIn } from "@/lib/time";
import { SmsClient } from "./sms-client";

export const metadata: Metadata = { title: "Text Messages" };
// Sending goes on after the answer (a few hundred texts take a minute or two).
export const maxDuration = 300;

export default async function SmsPage() {
  const me = await requireUser(STAFF);
  const db = await getDb();
  const [s, contacts, campaigns, replies] = await Promise.all([getSettings(db), smsContacts(db), listCampaigns(db), listReplies(db)]);
  const when = new Intl.DateTimeFormat("en-AU", { timeZone: s.timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <SmsClient
      isAdmin={me.role === "admin"}
      today={todayIn(s.timezone)}
      setup={{ enabled: smsEnabled(), from: smsFrom() ?? null, twoWay: smsTwoWay(), inbound: smsWebhookUrl("inbound"), orderLink: orderLink() }}
      reorderTexts={s.restockTexts}
      contacts={contacts}
      campaigns={campaigns.map(({ createdAt, stoppedAt, ...c }) => ({ ...c, at: when.format(createdAt), stopped: !!stoppedAt }))}
      replies={replies.map(({ at, ...r }) => ({ ...r, at: when.format(at) }))}
    />
  );
}
