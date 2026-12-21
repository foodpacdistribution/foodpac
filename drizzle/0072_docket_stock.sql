ALTER TABLE "delivery_dockets" ADD COLUMN "stock_status" text;--> statement-breakpoint
ALTER TABLE "delivery_dockets" ADD COLUMN "stock_ref" text;--> statement-breakpoint
CREATE INDEX "delivery_dockets_stock_idx" ON "delivery_dockets" USING btree ("stock_status");