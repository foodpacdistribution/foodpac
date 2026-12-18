import { getDb } from "@/lib/db";
import { reportError } from "@/lib/report-error";
import { sendOverdueReminders } from "@/lib/overdue";
import { sendRestockReminders } from "@/lib/restock";
import { sendWaitingRefunds } from "@/lib/refunds";
import { sendReorderTexts } from "@/lib/sms-campaigns";
import { sendMonthlyStatements } from "@/lib/statements";

export const maxDuration = 300;

/**
 * "Time to reorder?" emails and texts for regular customers due to order (see lib/restock), and payment
 * reminders for overdue invoices (lib/overdue), and on the 1st the monthly statements (lib/statements). Called every
 * morning by Vercel Cron (see vercel.json), which sends "Authorization: Bearer $CRON_SECRET".
 * Does nothing while reminders are switched off in Settings.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorised", { status: 401 });
  const started = Date.now();
  const db = await getDb();
  // Two jobs each morning (Vercel's free plan allows two scheduled jobs in all): one failing doesn't stop the other.
  let failed = false;
  const run = async <T,>(area: string, job: () => Promise<T>) => {
    try {
      return await job();
    } catch (err) {
      failed = true;
      await reportError(err, { area, detail: "Today's reminders may not have gone out." });
      return { error: "failed" };
    }
  };
  const refunds = await run("Refunds", () => sendWaitingRefunds(db));
  const restock = await run("Reorder reminders", () => sendRestockReminders(db));
  const texts = await run("Reorder texts", () => sendReorderTexts(db));
  // Before the overdue reminders: a customer whose statement shows what's overdue isn't reminded of it
  // again the same morning. Stops in time for those to run inside maxDuration.
  const statements = await run("Monthly statements", () => sendMonthlyStatements(db, { until: started + 220_000 }));
  const overdue = await run("Overdue reminders", () => sendOverdueReminders(db));
  return Response.json({ refunds, restock, texts, statements, overdue }, { status: failed ? 500 : 200 });
}
