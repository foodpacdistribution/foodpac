import { getDb } from "@/lib/db";
import { readTwilio } from "@/lib/sms";
import { deliveryReport } from "@/lib/sms-campaigns";

/** Twilio's delivery reports (?m= is our id for the text). Only signed requests count. */
export async function POST(req: Request) {
  const f = await readTwilio(req, "status");
  if (!f) return new Response("Invalid signature", { status: 403 });
  const id = new URL(req.url).searchParams.get("m") ?? "";
  if (/^[0-9a-f-]{36}$/i.test(id)) await deliveryReport(await getDb(), id, f);
  return new Response(null, { status: 204 });
}
