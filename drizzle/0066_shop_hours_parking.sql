ALTER TABLE "customers" ADD COLUMN "hours_source" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "hours" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "hours_week" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "always_open" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "hours_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "place_id" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "place_name" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "maps_url" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "business_status" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "parking" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "parking_note" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "parking_lat" double precision;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "parking_lng" double precision;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shop_open_min" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shop_close_min" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shop_closed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "close_buffer_min" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "before_open_min" integer DEFAULT 0 NOT NULL;