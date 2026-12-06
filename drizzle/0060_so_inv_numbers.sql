ALTER TABLE "sales_orders" ADD COLUMN "invoice_date" date;--> statement-breakpoint
-- Sales orders are numbered SO-… (their tax invoices INV-…, same number). Existing FP-… orders and
-- the deliveries made from them are renumbered; stock and credit history keep the number they had.
UPDATE "orders" SET "order_number" = 'SO-' || substring("order_number" from 4)
WHERE "order_number" ~ '^FP-[0-9]+$' AND "order_number" IN (SELECT "number" FROM "sales_orders");--> statement-breakpoint
UPDATE "sales_orders" SET "number" = 'SO-' || substring("number" from 4) WHERE "number" ~ '^FP-[0-9]+$';
