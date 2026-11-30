ALTER TABLE "sales_orders" ADD COLUMN "xero_exported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "xero_account" text DEFAULT '200' NOT NULL;