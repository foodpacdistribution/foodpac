import { getCurrentUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/planning";
import { toCsv } from "@/lib/product-import";
import { productSales, productsSold } from "@/lib/product-sales";
import { reportPeriod } from "@/lib/report-period";
import { todayIn } from "@/lib/time";

/** Product Sales as a spreadsheet, for the same dates: every product (or the search), or one product's invoice lines (?product=). */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !STAFF.includes(user.role)) return new Response("Unauthorised", { status: 401 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const db = await getDb();
  const tz = (await getSettings(db)).timezone;
  const { from, to } = reportPeriod(sp, todayIn(tz));
  const money = (c: number) => (c / 100).toFixed(2);
  const qty = (n: number) => Math.round(n * 100) / 100;
  let name = "product-sales";
  let rows: (string | number)[][];
  if (sp.product) {
    const s = /^[0-9a-f-]{36}$/i.test(sp.product) ? await productSales(db, sp.product, from, to, tz) : null;
    if (!s) return new Response("Product not found.", { status: 404 });
    name += `-${s.product.sku.replace(/[^\w.-]+/g, "-")}`;
    rows = [
      ["Invoice date", "Invoice", "Customer code", "Customer", "Product code", "Product", "Quantity", "Unit", "Amount ex GST (AUD)"],
      ...s.lines.map((l) => [l.day, l.invoice, l.customerCode, l.customer, s.product.sku, s.product.name, qty(l.qty), s.product.unit, money(l.cents)]),
      ["Total", "", "", "", "", "", qty(s.qty), s.product.unit, money(s.cents)],
    ];
  } else {
    rows = [
      ["Product code", "Product", "Quantity", "Unit", "Pack size", "Invoices", "Customers", "Sales ex GST (AUD)"],
      ...(await productsSold(db, from, to, tz, (sp.q ?? "").trim().slice(0, 100))).map((r) => [r.sku, r.name, qty(r.qty), r.unit, r.packSize, r.invoices, r.customers, money(r.cents)]),
    ];
  }
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="foodpac-${name}-${from}-to-${to}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
