import { getDb } from "@/lib/db";
import { readTwilio } from "@/lib/sms";
import { receiveReply } from "@/lib/sms-campaigns";

/** Twilio calls this when a customer texts us back (set as the number's "A message comes in" address). Only signed requests count. */
export async function POST(req: Request) {
  const f = await readTwilio(req, "inbound");
  if (!f) return new Response("Invalid signature", { status: 403 });
  if (f.From && f.MessageSid) await receiveReply(await getDb(), { providerId: f.MessageSid, from: f.From, body: f.Body ?? "" });
  // No automatic answer from us: Twilio confirms STOP and START itself.
  return new Response("<Response/>", { headers: { "Content-Type": "text/xml" } });
}
