import { Zip, ZipPassThrough } from "fflate";
import { siteInfo } from "@/app/(site)/site-info";
import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { invoiceFilters, listInvoices, MAX_DOWNLOAD } from "@/lib/invoice-list";
import { invoicePdf } from "@/lib/invoice-pdf";
import { invoicesToPrint } from "@/lib/invoices";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";

// Hundreds of PDFs take a while to draw.
export const maxDuration = 300;
// The zip is streamed: a function's response is capped at 4.5 MB unless it is (each PDF is ~200 KB).

const fileName = (s: string) => s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Tax invoices as PDFs: ?id= one invoice, or the Invoices list's filters (?customer=, ?from=, ?to=,
 * ?status=, ?q=) for every invoice it matches, newest first, as a zip of PDFs (one PDF if only one).
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const db = await getDb();
  const s = await getSettings(db);
  const one = /^[0-9a-f-]{36}$/i.test(sp.id ?? "") ? sp.id : null;
  const ids = one ? [one] : (await listInvoices(db, invoiceFilters(sp), s.timezone, 1, MAX_DOWNLOAD)).map((r) => r.id);
  // Tax invoices only: an order that isn't confirmed (or is cancelled) has none to download.
  const invoices = (await invoicesToPrint(db, { ids }, s.timezone)).filter((i) => i.so.invoiceStatus === "final" && i.so.status !== "cancelled");
  if (!invoices.length) return new Response("No tax invoices to download.", { status: 404 });
  const site = siteInfo(s);
  const pdf = async (i: (typeof invoices)[number]) => new Uint8Array(await invoicePdf({ ...i, bankDetails: s.bankDetails, site }));
  const name = (i: (typeof invoices)[number]) => `Invoice ${fileName(i.so.number)}.pdf`;

  const headers = { "Cache-Control": "private, no-store" };
  if (invoices.length === 1)
    return new Response(await pdf(invoices[0]), {
      headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name(invoices[0]).replace(/ /g, "-")}"` },
    });
  const who = sp.customer && invoices.every((i) => i.customer.id === sp.customer) ? fileName(invoices[0].customer.name) || "customer" : "all";
  // Each PDF is drawn and sent on before the next, stored as it is (PDFs are already compressed).
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) return controller.error(err);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      try {
        for (const i of invoices) {
          const file = new ZipPassThrough(name(i));
          zip.add(file);
          file.push(await pdf(i), true);
        }
        zip.end();
      } catch (e) {
        controller.error(e);
      }
    },
  });
  return new Response(body, {
    headers: { ...headers, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="invoices-${who}-${todayIn(s.timezone)}.zip"` },
  });
}
