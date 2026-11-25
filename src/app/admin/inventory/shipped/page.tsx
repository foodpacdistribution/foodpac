import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { ShippedClient } from "./shipped-client";

export const metadata: Metadata = { title: "Shipped invoices" };

export default async function ShippedInvoicesPage() {
  await requireUser(STAFF);
  return <ShippedClient />;
}
