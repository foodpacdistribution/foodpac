import { invoiceNo } from "@/lib/doc-numbers";
import { siteInfo } from "@/app/(site)/site-info";
import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InvoiceSheet } from "@/components/invoice-sheet";
import { shippingOf } from "@/lib/delivery-state";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { customers, salesOrderItems, salesOrders } from "@/lib/db/schema";
import { getSettings } from "@/lib/planning";
import { invoiceDelivery, issuedText } from "@/lib/invoices";

/** The title is the PDF's file name when the invoice is saved from the print window. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { title: "Invoice" };
  const [so] = await (await getDb()).select({ number: salesOrders.number }).from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  return { title: so ? `Invoice ${invoiceNo(so.number)}` : "Invoice" };
}

export default async function AdminInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser(STAFF);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await getDb();
  const [so] = await db.select().from(salesOrders).where(eq(salesOrders.id, id)).limit(1);
  if (!so) notFound();
  const [[c], items, s] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, so.customerId)).limit(1),
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)),
    getSettings(db),
  ]);
  // A tax invoice shows its invoice date; an order not confirmed yet is dated the day it's looked at.
  const issued = issuedText(so, s.timezone);
  return (
    <div className="text-leaf-950">
      <InvoiceSheet so={so} customer={c} items={items} issued={issued} bankDetails={s.bankDetails} site={siteInfo(s)} delivery={await invoiceDelivery(db, so, s.timezone)} shipping={so.invoiceStatus === "final" ? await shippingOf(db, so) : null} />
    </div>
  );
}
