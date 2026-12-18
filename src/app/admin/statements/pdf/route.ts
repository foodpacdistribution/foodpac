import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { statementPdf } from "@/lib/statement-pdf";
import { statementFor } from "@/lib/statements";
import { todayIn } from "@/lib/time";

/** One customer's statement of account as of today (?customer=), opened in the browser to read, print or save. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const id = new URL(req.url).searchParams.get("customer") ?? "";
  const db = await getDb();
  const today = todayIn((await getSettings(db)).timezone);
  const st = /^[0-9a-f-]{36}$/i.test(id) ? await statementFor(db, id, today) : null;
  if (!st) return new Response("Customer not found.", { status: 404 });
  return new Response(new Uint8Array(await statementPdf(st)), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="statement-${st.customer.code.replace(/[^\w.-]+/g, "-")}-${today}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
