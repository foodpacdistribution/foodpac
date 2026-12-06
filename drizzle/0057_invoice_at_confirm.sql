ALTER TABLE "sales_orders" ADD COLUMN "invoice_changed_at" timestamp with time zone;--> statement-breakpoint
-- No more proformas: a confirmed order's invoice is the tax invoice, issued the day it was placed.
UPDATE "sales_orders" SET "invoice_status" = 'final', "invoiced_at" = "created_at" WHERE "status" = 'confirmed' AND "invoice_status" = 'proforma';
