import type { Metadata } from "next";
import { siteInfo } from "@/app/(site)/site-info";
import { T } from "@/components/i18n";
import { InvoicePaper } from "@/components/invoice-sheet";
import { PrintAllButton } from "@/components/print-invoices";
import { Card, EmptyState } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { printIds } from "@/lib/invoice-print";
import { invoiceImages, invoicesToPrint } from "@/lib/invoices";
import { getSettings } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { FileText } from "lucide-react";

/** The title is the PDF's file name when the invoices are saved from the print window. */
export async function generateMetadata(): Promise<Metadata> {
  const s = await getSettings(await getDb());
  return { title: `Invoices ${todayIn(s.timezone)}` };
}

/**
 * Several invoices to print in one go, each starting on its own page, in the order they were
 * listed: ?ids= sales orders, or ?deliveries= delivery orders. ?print=1 opens the print window.
 */
export default async function PrintInvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser(STAFF);
  const sp = await searchParams;
  const db = await getDb();
  const s = await getSettings(db);
  const ids = printIds(sp.ids);
  const invoices = await invoicesToPrint(db, ids.length ? { ids } : { deliveries: printIds(sp.deliveries) }, s.timezone);
  if (!invoices.length)
    return (
      <Card>
        <EmptyState icon={FileText} title={<T>{"No invoices to print"}</T>}>
          <T>{"Tick orders in the list, then choose Print invoices."}</T>
        </EmptyState>
      </Card>
    );
  const images = await invoiceImages(db, invoices.flatMap((i) => i.items));
  const site = siteInfo(s);
  const cancelled = invoices.filter((i) => i.so.status === "cancelled").length;
  const proforma = invoices.filter((i) => i.so.status !== "cancelled" && i.so.invoiceStatus === "proforma").length;

  return (
    <div className="invoice-page text-leaf-950">
      <div className="no-print mx-auto mb-4 flex w-full max-w-[210mm] items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">
            <T vars={{ n: invoices.length }}>{invoices.length === 1 ? "{n} invoice" : "{n} invoices"}</T>
            {proforma > 0 && (
              <span className="font-normal text-amber-700">
                {" "}· <T vars={{ n: proforma }}>{"{n} still proforma (not a tax invoice)"}</T>
              </span>
            )}
            {cancelled > 0 && (
              <span className="font-normal text-red-700">
                {" "}· <T vars={{ n: cancelled }}>{"{n} cancelled"}</T>
              </span>
            )}
          </p>
          <p className="text-xs text-leaf-900/60">
            <T>{"A4, each invoice on its own page. Choose “Save as PDF” in the print window for one PDF of them all."}</T>
          </p>
        </div>
        <PrintAllButton auto={sp.print === "1"} />
      </div>
      <div className="space-y-6">
        {invoices.map(({ so, customer, items, issued, delivery }) => (
          <InvoicePaper key={so.id} so={so} customer={customer} items={items} issued={issued} bankDetails={s.bankDetails} site={site} images={images} delivery={delivery} />
        ))}
      </div>
    </div>
  );
}
