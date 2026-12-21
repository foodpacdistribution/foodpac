import type { Metadata } from "next";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { waitingDockets } from "@/lib/docket-stock";
import { ShippedClient } from "./shipped-client";

export const metadata: Metadata = { title: "Shipped invoices" };

export default async function ShippedInvoicesPage() {
  await requireUser(STAFF);
  // Drivers' invoice photos whose goods couldn't come off stock by themselves.
  const waiting = await waitingDockets(await getDb());
  return <ShippedClient waiting={waiting} />;
}
