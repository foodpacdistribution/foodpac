import { invoiceNo } from "@/lib/doc-numbers";
import { siteInfo } from "@/app/(site)/site-info";
import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InvoiceSheet } from "@/components/invoice-sheet";
import { shippingOf } from "@/lib/delivery-state";
import { requireShopper } from "@/lib/auth/dal";
import { offerOtherShop } from "@/lib/other-shop";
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

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireShopper();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !user.customerId) notFound();
  const db = await getDb();
  const [so] = await db
    .select()
    .from(salesOrders)
    .where(eq(salesOrders.id, id))
    .limit(1);
  offerOtherShop(user, so?.customerId, `/portal/orders/${id}/invoice`);
  if (!so || so.customerId !== user.customerId) notFound();
  const [[c], items, s] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, so.customerId)).limit(1),
    db.select().from(salesOrderItems).where(eq(salesOrderItems.salesOrderId, so.id)),
    getSettings(db),
  ]);
  // A tax invoice shows its invoice date; an order not confirmed yet is dated the day it's looked at.
  const issued = issuedText(so, s.timezone);

  return <InvoiceSheet so={so} customer={c} items={items} issued={issued} bankDetails={s.bankDetails} site={siteInfo(s)} delivery={await invoiceDelivery(db, so, s.timezone)} shipping={so.invoiceStatus === "final" ? await shippingOf(db, so) : null} />;
}
