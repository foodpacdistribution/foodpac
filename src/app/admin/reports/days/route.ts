import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { invoicesByDay } from "@/lib/invoice-list";
import { getSettings } from "@/lib/planning";
import { toCsv } from "@/lib/product-import";
import { reportPeriod } from "@/lib/report-period";
import { todayIn } from "@/lib/time";

/** The Sales Report's "Invoices per day" table as a spreadsheet: one row per day, and a total. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const db = await getDb();
  const s = await getSettings(db);
  const { from, to } = reportPeriod(Object.fromEntries(new URL(req.url).searchParams), todayIn(s.timezone));
  const days = await invoicesByDay(db, from, to, s.timezone);
  const money = (c: number) => (c / 100).toFixed(2);
  const sum = (k: "count" | "exGstCents" | "gstCents" | "totalCents" | "owingCents") => days.reduce((t, d) => t + d[k], 0);
  const csv = toCsv([
    ["Invoice date", "Invoices", "Ex GST (AUD)", "GST (AUD)", "Total inc GST (AUD)", "Still owing (AUD)"],
    ...days.map((d) => [d.day, d.count, money(d.exGstCents), money(d.gstCents), money(d.totalCents), money(d.owingCents)]),
    ["Total", sum("count"), money(sum("exGstCents")), money(sum("gstCents")), money(sum("totalCents")), money(sum("owingCents"))],
  ]);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="foodpac-invoices-per-day-${from}-to-${to}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
