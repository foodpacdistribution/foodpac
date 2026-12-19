import { Phone, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import { OpenAsCustomer } from "@/components/acting-strip";
import { CartContents } from "@/components/cart-contents";
import { T } from "@/components/i18n";
import Link from "@/components/link";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { requireUser, STAFF } from "@/lib/auth/dal";
import { customerCarts } from "@/lib/customer-carts";
import { getDb } from "@/lib/db";
import { dateFormat } from "@/lib/i18n/server";
import { getSettings } from "@/lib/planning";

export const metadata: Metadata = { title: "Customer Carts" };

/** What every customer has in their cart and hasn't ordered yet, last changed first. */
export default async function CartsPage() {
  await requireUser(STAFF);
  const db = await getDb();
  const [carts, s] = await Promise.all([customerCarts(db), getSettings(db)]);
  const fmt = await dateFormat({ timeZone: s.timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <>
      <PageHeader title={<T>{"Customer Carts"}</T>} subtitle={<T>{"What customers have put in their cart and haven't ordered yet. Reload the page for the latest."}</T>} />
      {!carts.length ? (
        <Card>
          <EmptyState icon={ShoppingCart} title="All carts are empty">
            {"When a customer adds products in the shop, they show here until the order is placed."}
          </EmptyState>
        </Card>
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {carts.map((c) => (
            <Card key={c.customer.id} className="overflow-hidden">
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <Link href={`/admin/customers/${c.customer.id}#cart`} className="font-semibold text-blue-700 hover:underline">
                    {c.customer.name}
                  </Link>
                  <p className="text-xs text-slate-500">
                    <span className="font-mono">{c.customer.code}</span>
                    {c.updatedAt && (
                      <>
                        {" · "}
                        <T vars={{ when: fmt.format(c.updatedAt) }}>{"changed {when}"}</T>
                      </>
                    )}
                  </p>
                  {c.customer.held && (
                    <Badge tone="red" className="mt-1">
                      <T>{"Account locked"}</T>
                    </Badge>
                  )}
                </div>
                {c.customer.phone && (
                  <a href={`tel:${c.customer.phone.replace(/\s+/g, "")}`} className="flex shrink-0 items-center gap-1 text-xs text-slate-600 hover:text-blue-700">
                    <Phone className="size-3.5" /> {c.customer.phone}
                  </a>
                )}
              </div>
              <CartContents cart={c} />
              <div className="border-t border-line p-3">
                <OpenAsCustomer customerId={c.customer.id} size="sm" className="w-full" />
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
