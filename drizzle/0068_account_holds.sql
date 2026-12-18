ALTER TABLE "cart_items" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "held_reason" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "held_by" uuid;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_held_by_users_id_fk" FOREIGN KEY ("held_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;